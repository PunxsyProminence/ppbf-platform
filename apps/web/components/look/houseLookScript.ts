import { LOOK_FOR_EVERYBODY, LOOK_KEY } from './looks';

/**
 * Puts the look on <html> before the page is painted, so a device in the new
 * look never flashes the old one. The same answer as useRoomLook('house'): the
 * address, then what this device keeps, then everybody's. No look on <html>
 * means the old one, and no rule in house-look.css then matches anything.
 */
export const HOUSE_LOOK_SCRIPT = `(function(){var l=${JSON.stringify(LOOK_FOR_EVERYBODY.house)},k;try{k=localStorage.getItem(${JSON.stringify(LOOK_KEY)})}catch(e){}`
  + `if(k==='old'||k==='new')l=k;k=new URLSearchParams(location.search).get('look');if(k==='old'||k==='new')l=k;`
  + `if(l==='new')document.documentElement.setAttribute('data-look','new')})()`;
