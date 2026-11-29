'use strict';
const menuButton=document.getElementById('menuToggle');
const menu=document.getElementById('mainNav');
if(menuButton&&menu){
  const setMenu=open=>{
    menu.classList.toggle('open',open);
    menuButton.setAttribute('aria-expanded',String(open));
    menuButton.setAttribute('aria-label',open?'Закрыть меню':'Открыть меню');
    menuButton.textContent=open?'×':'☰';
  };
  menuButton.addEventListener('click',()=>setMenu(!menu.classList.contains('open')));
  // закрываем меню: по ссылке, по тапу вне меню, по Escape
  menu.addEventListener('click',e=>{if(e.target.closest('a'))setMenu(false);});
  document.addEventListener('click',e=>{
    if(menu.classList.contains('open')&&!menu.contains(e.target)&&!menuButton.contains(e.target))setMenu(false);
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&menu.classList.contains('open')){setMenu(false);menuButton.focus();}
  });
  // при расширении окна (поворот телефона/планшета) сбрасываем состояние
  window.matchMedia('(min-width:701px)').addEventListener('change',e=>{if(e.matches)setMenu(false);});
}
document.querySelectorAll('[data-year]').forEach(node=>node.textContent=new Date().getFullYear());
