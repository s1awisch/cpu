'use strict';

const $ = s => document.querySelector(s);
const state = {
  data:[],byId:new Map(),selected:new Set(),
  query:'',filter:'',limit:25,mode:'search',sort:'popular'
};

const PAGE=25; // сколько процессоров показываем за раз

const MAX_SELECTED=12;
let searchTimer=null;

const numericKeys=new Set([
  'cpumark','threadmark','cores','threads','cpucount'
]);

const metricDefs=[
  {key:'cpumark',label:'CpuMark · многопоток',unit:'',higher:true},
  {key:'threadmark',label:'ThreadMark · однопоток',unit:'',higher:true},
  {key:'cores',label:'Ядра',unit:'',higher:true},
  {key:'threads',label:'Потоки',unit:'',higher:true},
  {key:'clock',label:'Базовая частота',unit:' ГГц',higher:true},
  {key:'turbo',label:'Турбо-частота',unit:' ГГц',higher:true},
  {key:'tdp',label:'TDP',unit:' Вт',higher:false},
  {key:'price',label:'Цена',unit:'',higher:false},
  {key:'value',label:'Цена за 1\u00a0000 CpuMark',unit:'',higher:false},
  {key:'socket',label:'Сокет',text:true},
  {key:'release',label:'Дата выхода',text:true},
  {key:'category',label:'Категория',text:true},
  {key:'cpucount',label:'Количество CPU',unit:'',higher:true,noBest:true}
];

function parseCSV(text){
  // Detect delimiter outside quoted fields (commas inside names must not affect detection).
  const sample=(String(text).replace(/^\uFEFF/,'').split(/\r?\n/,1)[0]||'');
  const delimiters=[',',';','\t'];
  const counts=delimiters.map(delim=>{
    let quoted=false,count=0;
    for(let i=0;i<sample.length;i++){
      if(sample[i]==='"'&&quoted&&sample[i+1]==='"'){i++;continue;}
      if(sample[i]==='"')quoted=!quoted;
      else if(sample[i]===delim&&!quoted)count++;
    }
    return count;
  });
  const delim=delimiters[counts.indexOf(Math.max(...counts))];
  const rows=[];let row=[],field='',quoted=false;
  text=String(text).replace(/^\uFEFF/,'');

  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){
      if(c==='"'&&text[i+1]==='"'){field+='"';i++;}
      else if(c==='"')quoted=false;
      else field+=c;
    }else if(c==='"')quoted=true;
    else if(c===delim){row.push(field);field='';}
    else if(c==='\n'){
      row.push(field.replace(/\r$/,''));
      rows.push(row);row=[];field='';
    }else field+=c;
  }
  if(quoted)throw Error('В CSV есть незакрытое поле в кавычках');
  if(field.length||row.length){row.push(field.replace(/\r$/,''));rows.push(row);}
  return rows.filter(r=>r.some(x=>String(x).trim()!==''));
}

function numberValue(raw){
  if(raw==null||String(raw).trim()==='')return null;
  let s=String(raw).trim().replace(/[^\d,.\-]/g,'');
  if(!s)return null;

  // Handle both 1,234.56 and 1.234,56; a lone comma is treated as decimal.
  if(s.includes(',')&&s.includes('.')){
    if(s.lastIndexOf(',')>s.lastIndexOf('.')) s=s.replace(/\./g,'').replace(',','.');
    else s=s.replace(/,/g,'');
  }else if(s.includes(',')){
    const parts=s.split(',');
    s=parts.length===2&&parts[1].length!==3?s.replace(',','.'):s.replace(/,/g,'');
  }else if((s.match(/\./g)||[]).length>1){
    const parts=s.split('.');
    s=parts.slice(0,-1).join('')+'.'+parts.at(-1);
  }

  const n=Number(s);
  return Number.isFinite(n)?n:null;
}

function cell(raw,key){
  const v=String(raw??'').trim();
  if(!v)return null;
  if(numericKeys.has(key))return numberValue(v);
  if(['price','tdp','clockspeed','turbospeed'].includes(key)){
    const n=numberValue(v);
    return n!=null&&n>0?n:null; // «-1 W» и 0 в источнике означают «нет данных»
  }
  return v;
}

function formatNum(n,digits=0){
  return n==null||!Number.isFinite(Number(n))
    ?'—'
    :Number(n).toLocaleString('ru-RU',{
      maximumFractionDigits:digits,
      minimumFractionDigits:digits
    });
}

// Без хвостовых нулей: 65 Вт, 3,4 ГГц (а не 65,00 и 3,40)
function fmt(n,max=2){
  return n==null||!Number.isFinite(Number(n))?'—':Number(n).toLocaleString('ru-RU',{maximumFractionDigits:max});
}

const CATEGORY_RU={desktop:'ПК',laptop:'Ноутбук',server:'Сервер','mobile/embedded':'Mobile/Embedded'};
function categoryLabel(raw){
  return String(raw||'').split(',').map(x=>x.trim()).filter(x=>x&&x!=='Unknown')
    .map(x=>CATEGORY_RU[x.toLowerCase()]||x).join(', ');
}

// Для поиска: нижний регистр, дефисы/подчёркивания как пробелы («i5-12400» = «i5 12400»)
function normSearch(s){
  return String(s??'').toLocaleLowerCase('ru').replace(/[-_/,()[\]]+/g,' ').replace(/\s+/g,' ').trim();
}

function escapeHTML(s){
  return String(s??'').replace(/[&<>"']/g,c=>({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[c]));
}

function cpuValue(c){
  return c.price>0&&c.cpumark>0?c.price/c.cpumark*1000:null;
}

function makeId(c){
  // Stable across CSV reordering; cpuid is preferred when the source provides it.
  if(c.cpuid!=null&&String(c.cpuid).trim()!=='') return `cpu:${String(c.cpuid).trim()}`;
  return `cpu:${[c.cpuname,c.category,c.socket,c.cores,c.threads].map(v=>String(v??'').trim().toLowerCase()).join('|')}`;
}

function loadCSV(text){
  const rows=parseCSV(text);
  if(rows.length<2)throw Error('В файле нет строк с процессорами');

  const headers=rows[0].map(h=>String(h).replace(/^\uFEFF/,'').trim().toLowerCase());
  const parsed=[];

  const idCounts=new Map();
  rows.slice(1).forEach((r,i)=>{
    const o={};
    headers.forEach((h,j)=>o[h]=cell(r[j],h));
    if(!o.cpuname)return;

    o._hay=normSearch([o.cpuname,o.socket,o.category,o.releasedate,o.cpuid].join(' '));
    o._tier=popularTier(o);
    o.clock=o.clockspeed;
    o.turbo=o.turbospeed;
    o.release=o.releasedate;
    const baseId=makeId(o);
    const occurrence=idCounts.get(baseId)||0;
    idCounts.set(baseId,occurrence+1);
    o._id=occurrence?`${baseId}#${occurrence}`:baseId;
    parsed.push(o);
  });

  if(!parsed.length)throw Error('В CSV не найдены процессоры: проверь столбец cpuname');

  state.data=parsed;
  state.byId=new Map(parsed.map(c=>[c._id,c]));
  state.selected=new Set([...state.selected].filter(id=>state.byId.has(id)));
  try{
    const qs=new URLSearchParams(location.search).get('compare');
    if(qs){
      const want=qs.split(',').map(x=>x.trim()).filter(Boolean);
      const sel=want.map(w=>parsed.find(c=>String(c.cpuid)===w)).filter(Boolean).map(c=>c._id).slice(0,MAX_SELECTED);
      if(sel.length>=2){state.selected=new Set(sel);history.replaceState(null,'',location.pathname+'#compare');}
    }
  }catch(e){}
  if(location.hash==='#compare'&&state.selected.size>=2)state.mode='compare';

  persist();
  document.querySelectorAll('[data-cpu-count]').forEach(n=>n.textContent=parsed.length.toLocaleString('ru-RU'));
  $('#dataStatus').textContent=`${parsed.length.toLocaleString('ru-RU')} CPU`;
  $('#resultCount').textContent=`${parsed.length.toLocaleString('ru-RU')} процессоров в базе`;
  render();
}

function persist(){
  try{
    localStorage.setItem('cpu-compare-selection-v2',JSON.stringify([...state.selected]));
  }catch(e){}
}

try{
  state.selected=new Set(JSON.parse(localStorage.getItem('cpu-compare-selection-v2')||'[]'));
}catch(e){}

function categoryMatches(c,type){
  if(!type)return true;
  const v=String(c.category||'').toLowerCase();
  if(type==='Mobile/Embedded')return /mobile|embedded/.test(v);
  return v.includes(type.toLowerCase());
}

/* Популярность: сначала модели из ручного списка (assets/js/popular.js) в его порядке,
   затем обычные ПК/ноутбуки, затем мобильные/встраиваемые, в конце серверные и многопроцессорные.
   Внутри каждой группы — по CpuMark. */
const popularRank=new Map((window.POPULAR_CPUS||[]).map((n,i)=>[n,i]));
function popularTier(c){
  if(popularRank.has(c.cpuname))return 0;
  const cat=String(c.category||'').toLowerCase();
  const multi=Number(c.cpucount)>1||/^\[/.test(c.cpuname);
  if(multi||cat.includes('server')||!cat||cat==='unknown')return 3;
  // рабочие станции/HEDT — не «массовые», уходят после обычных ПК и ноутбуков
  if(/Threadripper|Xeon|EPYC|Opteron|\bPRO\b/i.test(c.cpuname))return 2;
  if(cat.includes('desktop')||cat.includes('laptop'))return 1;
  return 2;
}
function comparePopular(a,b){
  const ta=a._tier,tb=b._tier;
  if(ta!==tb)return ta-tb;
  if(ta===0)return popularRank.get(a.cpuname)-popularRank.get(b.cpuname);
  return compareNumeric(b.cpumark,a.cpumark);
}

function compareNumeric(a,b){
  const av=a==null||!Number.isFinite(Number(a))?null:Number(a);
  const bv=b==null||!Number.isFinite(Number(b))?null:Number(b);
  if(av===null&&bv===null)return 0;
  if(av===null)return 1;
  if(bv===null)return -1;
  return av-bv;
}

function filtered(){
  // Все слова запроса должны встретиться в названии/сокете/категории — порядок не важен:
  // «ryzen 7800x3d» найдёт «AMD Ryzen 7 7800X3D».
  const words=normSearch(state.query).split(' ').filter(Boolean);

  const list=state.data.filter(c=>{
    if(!categoryMatches(c,state.filter))return false;
    return words.every(w=>c._hay.includes(w));
  });

  list.sort((a,b)=>{
    if(state.sort==='popular')
      return comparePopular(a,b);

    if(state.sort==='name')
      return String(a.cpuname).localeCompare(String(b.cpuname),'ru');

    if(state.sort==='thread')
      return compareNumeric(b.threadmark,a.threadmark);

    if(state.sort==='price')
      return compareNumeric(a.price,b.price);

    return compareNumeric(b.cpumark,a.cpumark);
  });

  return list;
}

function render(){
  if(state.mode==='compare'&&state.selected.size>=2)showCompare();
  else{
    state.mode='search';
    showSearch();
  }
  updateSticky();
}

function showSearch(){
  $('#searchHeader').hidden=false;
  $('.catalog-top').hidden=false;
  $('#catalogHeading').hidden=false;
  $('#searchView').hidden=false;
  $('#compareView').hidden=true;

  const list=filtered();
  const shown=list.slice(0,state.limit);

  state.found=list.length;
  updateCount();

  if(!list.length){
    $('#searchResults').innerHTML=
      '<div class="empty"><div class="empty-icon">⌕</div><h2>Ничего не найдено</h2><p>Попробуй изменить запрос или категорию.</p></div>';
    return;
  }

  let html='<div class="result-list" aria-label="Список процессоров">';

  for(const c of shown){
    const chosen=state.selected.has(c._id);
    const tags=[];

    if(c.cpumark!=null)
      tags.push(`<span class="tag score">${formatNum(c.cpumark)} CpuMark</span>`);

    if(c.cores!=null&&c.threads!=null)
      tags.push(`<span class="tag">${formatNum(c.cores)} ядер / ${formatNum(c.threads)} потоков</span>`);
    else if(c.cores!=null)
      tags.push(`<span class="tag">${formatNum(c.cores)} ядер</span>`);

    if(c.socket&&c.socket!=='Unknown')
      tags.push(`<span class="tag">${escapeHTML(c.socket)}</span>`);

    if(c.price!=null)
      tags.push(`<span class="tag">$${formatNum(c.price,2)}</span>`);

    const cat=categoryLabel(c.category);
    if(cat&&!state.filter)
      tags.push(`<span class="tag category">${escapeHTML(cat)}</span>`);

    html+=`
      <button class="cpu-card ${chosen?'selected':''}"
        data-id="${escapeHTML(c._id)}" aria-pressed="${chosen}">
        <span class="check" aria-hidden="true">✓</span>
        <span class="cpu-info">
          <span class="cpu-name">${escapeHTML(c.cpuname)}</span>
          <span class="cpu-tags">${tags.join('')}</span>
        </span>
      </button>`;
  }

  html+='</div>';

  if(list.length>state.limit){
    html+=`<button class="load-more" id="loadMore">
      Показать ещё ${Math.min(PAGE,list.length-state.limit)} · осталось ${(list.length-state.limit).toLocaleString('ru-RU')}
    </button>`;
  }

  $('#searchResults').innerHTML=html;
}

function updateCount(){
  $('#resultCount').textContent=
    `${(state.found||0).toLocaleString('ru-RU')} найдено · выбрано ${state.selected.size}/${MAX_SELECTED}`;
}

function pluralRu(n,one,few,many){
  const n10=n%10,n100=n%100;
  if(n10===1&&n100!==11)return one;
  if(n10>=2&&n10<=4&&(n100<12||n100>14))return few;
  return many;
}

function updateSticky(){
  const n=state.selected.size;
  const show=state.mode==='search'&&n>=1;
  $('#stickyBar').classList.toggle('visible',show);
  document.body.classList.toggle('has-bar',show);
  const btn=$('#compareBtn');
  const ready=n>=2;
  btn.setAttribute('aria-disabled',String(!ready));
  btn.textContent=ready
    ?`Сравнить ${n} ${pluralRu(n,'процессор','процессора','процессоров')}`
    :'Выбери ещё один процессор';
}

function toast(msg){
  const t=$('#toast');
  t.textContent=msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer=setTimeout(()=>t.classList.remove('show'),1900);
}

function toggle(id){
  if(state.selected.has(id))state.selected.delete(id);
  else{
    if(state.selected.size>=MAX_SELECTED){
      toast(`Можно выбрать максимум ${MAX_SELECTED} процессоров`);
      return;
    }
    state.selected.add(id);
  }
  persist();
  const card=document.querySelector(`.cpu-card[data-id="${CSS.escape(id)}"]`);
  if(card&&state.mode==='search'){
    const on=state.selected.has(id);
    card.classList.toggle('selected',on);
    card.setAttribute('aria-pressed',String(on));
    updateCount();
    updateSticky();
  }else render();
}

function showCompare(){
  $('#searchHeader').hidden=true;
  $('.catalog-top').hidden=true;
  $('#catalogHeading').hidden=true;
  $('#searchView').hidden=true;
  $('#compareView').hidden=false;

  const cpus=[...state.selected].map(id=>state.byId.get(id)).filter(Boolean);

  if(cpus.length<2){
    state.mode='search';
    render();
    return;
  }

  let html=`
    <div class="compare-head">
      <button class="back" id="backBtn" aria-label="Назад к списку">←</button>
      <div class="compare-title">
        <h2>Сравнение</h2>
        <p>${cpus.length} выбрано · таблицу можно листать вбок</p>
      </div>
      <button class="text-btn" id="clearBtn">Очистить</button>
    </div>`;

  html+='<div class="selected-strip">';

  cpus.forEach(c=>{
    html+=`
      <div class="selected-chip">
        <span>${escapeHTML(c.cpuname)}</span>
        <button data-remove="${escapeHTML(c._id)}" aria-label="Убрать ${escapeHTML(c.cpuname)}">×</button>
      </div>`;
  });

  html+=`
    </div>
    <div class="section-title">Характеристики</div>
    <div class="table-hint">Листай таблицу по горизонтали — названия параметров останутся на месте</div>
    <div class="table-wrap">
      <table class="compare-table">
        <thead><tr><th>Параметр</th>`;

  cpus.forEach(c=>{
    html+=`
      <th>
        <span class="th-name">${escapeHTML(shortName(c.cpuname))}</span>
        <button class="remove-col" data-remove="${escapeHTML(c._id)}" aria-label="Убрать ${escapeHTML(c.cpuname)}">×</button>
      </th>`;
  });

  html+='</tr></thead><tbody>';

  metricDefs.forEach(m=>{
    const vals=cpus.map(c=>m.key==='value'?cpuValue(c):c[m.key]);
    const valid=vals.filter(v=>v!=null&&v!==''&&Number.isFinite(Number(v)));
    const nums=valid.map(Number);
    const allEqual=nums.length>1&&nums.every(n=>n===nums[0]);
    // «Лучшее» подсвечиваем только там, где это имеет смысл и значения различаются
    const best=nums.length>1&&!allEqual&&!m.noBest
      ?(m.higher?Math.max(...nums):Math.min(...nums))
      :null;

    html+=`<tr><td>${m.label}</td>`;

    vals.forEach(v=>{
      if(v==null||v===''||v==='Unknown'){ // «Unknown» в источнике = данных нет
        html+='<td class="missing">—</td>';
        return;
      }

      const isBest=best!==null&&!m.text&&Number(v)===best;

      let display=m.key==='price'
        ?'$'+formatNum(v,2)
        :m.key==='value'
          ?'$'+formatNum(v,2)
          :m.key==='category'
            ?escapeHTML(categoryLabel(v)||'—')
            :m.unit
              ?fmt(v,2)+m.unit
              :typeof v==='number'
                ?formatNum(v)
                :escapeHTML(v);

      html+=`<td class="${isBest?'best':''}">${display}</td>`;
    });

    html+='</tr>';
  });

  html+=`
      </tbody>
      </table>
    </div>
    <div class="section-title">Визуальное сравнение</div>
    <div class="metrics-grid">`;

  html+=makeBars(
    'CpuMark — многопоток',
    'Общая многопоточная производительность · больше — лучше',
    cpus,'cpumark',false
  );

  html+=makeBars(
    'ThreadMark — однопоток',
    'Производительность одного потока · больше — лучше',
    cpus,'threadmark',false
  );

  html+=makeBars(
    'Турбо-частота',
    'Максимальная заявленная частота · больше — выше',
    cpus,'turbo',false
  );

  html+=makeBars(
    'Энергоэффективность',
    'CpuMark на 1 Вт TDP · больше — эффективнее',
    cpus,'efficiency',false
  );

  html+=makeBars(
    'Цена за 1 000 CpuMark',
    'Ориентировочная цена производительности · меньше — выгоднее',
    cpus,'value',true
  );

  html+=`
    </div>
    ${makeHighlights(cpus)}
    <div class="notice">
      Полосы показывают отношение результата к лучшему значению в сравнении,
      а не растянутую разницу между минимумом и максимумом.
      Цены и показатель «Цена за 1 000 CpuMark» ориентировочные.
      Они зависят от актуальности исходной базы и не учитывают состояние товара,
      регион и стоимость платформы. Пустые значения в базе показаны как «—».
    </div>`;

  $('#compareView').innerHTML=html;
}

/*
  Новая логика полос:
  Для показателей, где больше — лучше:
    6700 / 7000 * 100 = 95,7%

  Для показателей, где меньше — лучше:
    лучшее значение / текущее значение * 100

  Таким образом, полосы отражают реальное соотношение значений,
  а не искусственно растянутый диапазон от 20 до 100%.
*/
function makeHighlights(cpus){
  const metrics=[
    {key:'cpumark',title:'Многопоточная мощность',note:'CpuMark · больше лучше',higher:true,format:v=>`${formatNum(v)} баллов`},
    {key:'threadmark',title:'Однопоточная мощность',note:'ThreadMark · больше лучше',higher:true,format:v=>`${formatNum(v)} баллов`},
    {key:'turbo',title:'Максимальная частота',note:'Турбо · больше лучше',higher:true,format:v=>`${fmt(v,2)} ГГц`},
    {key:'efficiency',title:'Энергоэффективность',note:'CpuMark на 1 Вт TDP · больше лучше',higher:true,format:v=>`${formatNum(v,1)} балл/Вт`},
    {key:'value',title:'Выгодность покупки',note:'Цена за 1 000 CpuMark · меньше лучше',higher:false,format:v=>`$${formatNum(v,2)}`}
  ];
  let shown=0;
  const cards=metrics.map(m=>{
    const values=cpus.map(cpu=>{
      let value=m.key==='value'?cpuValue(cpu)
        :m.key==='efficiency'?(Number(cpu.tdp)>0&&Number.isFinite(Number(cpu.cpumark))?Number(cpu.cpumark)/Number(cpu.tdp):null)
        :cpu[m.key];
      return {cpu,value};
    }).filter(x=>x.value!=null&&Number.isFinite(Number(x.value))&&Number(x.value)>=0);
    if(!values.length)return '';
    const bestValue=m.higher?Math.max(...values.map(x=>Number(x.value))):Math.min(...values.map(x=>Number(x.value)));
    const winners=values.filter(x=>Number(x.value)===bestValue);
    // Если лидерами оказались все процессоры сразу — это «ничья», а не победитель
    const allTie=winners.length===values.length&&values.length>1;
    const names=allTie?'все процессоры равны':winners.map(x=>escapeHTML(shortName(x.cpu.cpuname))).join(', ');
    const tie=winners.length>1;
    shown++;
    return `<article class="highlight-card ${m.key==='value'?'highlight-value':''}">
      <div class="highlight-index">${String(shown).padStart(2,'0')}</div>
      <div class="highlight-content">
        <div class="highlight-top">${m.title}</div>
        <div class="highlight-result">${m.format(bestValue)}</div>
        <div class="highlight-winner">${allTie?'Ничья':tie?'Лидеры':'Лидер'}: <strong>${names}</strong></div>
        <div class="highlight-note">${m.note}</div>
      </div>
    </article>`;
  }).filter(Boolean).join('');
  if(!cards)return '';
  return `<section class="highlights" aria-label="Краткие итоги сравнения">
    <div class="highlights-heading">
      <div><div class="highlights-kicker">ИТОГ ПО КРИТЕРИЯМ</div><div class="highlights-title">Краткие итоги</div></div>
      <span>Лидер в каждой категории</span>
    </div>
    <div class="highlights-grid">${cards}</div>
  </section>`;
}

function makeBars(title,note,cpus,key,lower){
  const vals=cpus.map(c=>{
    if(key==='value')return cpuValue(c);
    if(key==='efficiency'){
      const score=Number(c.cpumark),tdp=Number(c.tdp);
      return Number.isFinite(score)&&score>=0&&Number.isFinite(tdp)&&tdp>0?score/tdp:null;
    }
    return c[key];
  });

  const valid=vals
    .filter(v=>v!=null&&Number.isFinite(Number(v))&&Number(v)>=0)
    .map(Number);

  if(!valid.length)return '';

  const best=lower?Math.min(...valid):Math.max(...valid);

  let html=`
    <div class="metric-card">
      <div class="metric-head">
        <div class="metric-name">${title}</div>
      </div>
      <div class="metric-note">${note}</div>`;

  cpus.forEach((c,i)=>{
    const v=vals[i];
    if(v==null||!Number.isFinite(Number(v))||Number(v)<0)return;

    const n=Number(v);
    let pct=0;

    if(best===0){
      pct=n===0?100:0;
    }else if(lower){
      pct=n>0?(best/n)*100:0;
    }else{
      pct=(n/best)*100;
    }

    pct=Math.max(0,Math.min(100,pct));

    const isBest=n===best&&valid.length>1&&!valid.every(x=>x===valid[0]);
    const label=key==='value'?'$'+formatNum(n,2)
      :key==='turbo'?fmt(n,2)+' ГГц'
      :key==='efficiency'?formatNum(n,1)+' балл/Вт'
      :formatNum(n);

    html+=`
      <div class="bar-item">
        <div class="bar-labels">
          <span>${escapeHTML(shortName(c.cpuname))}</span>
          <strong class="${isBest?'best':''}">${label}</strong>
        </div>
        <div class="bar-track">
          <div class="bar-fill ${isBest?'best':''}"
            style="width:${pct.toFixed(2)}%"></div>
        </div>
      </div>`;
  });

  return html+'</div>';
}

function shortName(n){
  let s=String(n||'');
  if(s.length>25)s=s.replace(/^(AMD|Intel)\s+/,'');
  return s;
}

/* Сравнение живёт в истории браузера (#compare): кнопка «Назад» на телефоне
   возвращает к списку, а не уводит с сайта. */
function scrollToCatalog(){
  const el=document.getElementById('catalog');
  if(el)window.scrollTo({top:el.getBoundingClientRect().top+window.scrollY-72,behavior:'auto'});
}

function goSearch(fromPop){
  state.mode='search';
  if(!fromPop&&location.hash==='#compare'){
    // Пришли по прямой ссылке (своей записи в истории нет) — просто убираем хэш, не уходя с сайта
    if(history.state&&history.state.compare)history.back();
    else history.replaceState(null,'',location.pathname+location.search);
  }
  render();
  if(!fromPop)scrollToCatalog();
}

function goCompare(){
  if(state.selected.size<2){
    toast('Выбери минимум 2 процессора');
    return;
  }
  state.mode='compare';
  if(location.hash!=='#compare')history.pushState({compare:1},'','#compare');
  render();
  scrollToCatalog();
}

window.addEventListener('popstate',()=>{
  if(location.hash==='#compare'&&state.selected.size>=2){state.mode='compare';render();scrollToCatalog();}
  else{state.mode='search';render();}
});

function removeSelected(id){
  state.selected.delete(id);
  persist();
  if(state.selected.size<2)goSearch();
  else render();
}

function clearAll(){
  if(!confirm('Убрать все выбранные процессоры?'))return;
  state.selected.clear();
  persist();
  if(state.mode==='compare')goSearch();
  else render();
}

/* Поиск с небольшой задержкой, чтобы не перерисовывать список
   на каждый быстрый ввод символа. */
$('#search').addEventListener('input',e=>{
  state.query=e.target.value;
  state.limit=PAGE;
  $('#clearSearch').hidden=!state.query;

  clearTimeout(searchTimer);
  searchTimer=setTimeout(showSearch,100);
});

$('#search').addEventListener('keydown',e=>{
  if(e.key==='Enter')e.target.blur();
});

$('#clearSearch').addEventListener('click',()=>{
  $('#search').value='';
  state.query='';
  $('#clearSearch').hidden=true;
  state.limit=PAGE;
  showSearch();
  $('#search').focus();
});

$('#filters').addEventListener('click',e=>{
  const b=e.target.closest('[data-type]');
  if(!b)return;

  document.querySelectorAll('.filter').forEach(x=>{
    x.classList.toggle('active',x===b);
    x.setAttribute('aria-pressed',String(x===b));
  });

  state.filter=b.dataset.type;
  state.limit=PAGE;
  showSearch();
});

$('#sort').addEventListener('change',e=>{
  state.sort=e.target.value;
  showSearch();
});

$('#searchResults').addEventListener('click',e=>{
  const card=e.target.closest('[data-id]');

  if(card){
    toggle(card.dataset.id);
    return;
  }

  if(e.target.id==='loadMore'){
    state.limit+=PAGE;
    showSearch();
  }
});

$('#compareBtn').addEventListener('click',goCompare);
$('#stickyClear').addEventListener('click',clearAll);

$('#compareView').addEventListener('click',e=>{
  if(e.target.closest('#backBtn'))goSearch();
  else if(e.target.closest('#clearBtn'))clearAll();
  else{
    const b=e.target.closest('[data-remove]');
    if(b)removeSelected(b.dataset.remove);
  }
});

async function start(){
  try{
    const response=await fetch('/data.csv',{cache:'no-store'});
    if(!response.ok)throw Error('HTTP '+response.status);
    loadCSV(await response.text());
  }catch(err){
    $('#dataStatus').textContent='База не загружена';
    $('#dataStatus').style.color='var(--red)';
    $('#resultCount').textContent='Нужен файл data.csv';

    $('#searchResults').innerHTML=`
      <div class="empty">
        <div class="empty-icon">▤</div>
        <h2>Не удалось загрузить базу</h2>
        <p>Проверь, что <b>data.csv</b> лежит рядом с index.html и сайт открыт через локальный сервер.
        Или загрузи CSV вручную.</p>
        <label class="file-label">
          Выбрать CSV
          <input id="fileInput" type="file" accept=".csv,text/csv" hidden>
        </label>
      </div>`;
  }
}

document.addEventListener('change',e=>{
  if(e.target.id==='fileInput'&&e.target.files[0]){
    const reader=new FileReader();

    reader.onload=()=>{
      try{
        loadCSV(reader.result);
        toast('База успешно загружена');
      }catch(err){
        alert('Ошибка CSV: '+err.message);
      }
    };

    reader.onerror=()=>toast('Не удалось прочитать CSV-файл');
    reader.readAsText(e.target.files[0]);
  }
});

start();
