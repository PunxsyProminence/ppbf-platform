import { LOOK_FOR_EVERYBODY, LOOK_KEY } from './looks';

/**
 * Puts the look on <html> before the page is painted, so a device in the new
 * look never flashes the old one. The same answer as useRoomLook('house'): the
 * address, then what this device keeps, then everybody's ('try' is the new house). No look on <html>
 * means the old one, and no rule in house-look.css then matches anything.
 */
export const HOUSE_LOOK_SCRIPT = `(function(){var a=/^(old|new|try)$/,l=null,k;try{k=localStorage.getItem(${JSON.stringify(LOOK_KEY)})}catch(e){}`
  + `if(a.test(k))l=k;k=new URLSearchParams(location.search).get('look');if(a.test(k))l=k;`
  + `if((l==='old'?'old':l==='try'?'new':${JSON.stringify(LOOK_FOR_EVERYBODY.house)})==='new')document.documentElement.setAttribute('data-look','new')})()`;
