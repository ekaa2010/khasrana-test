/* KHASRANA MASTER — approved economy catalog (same numbers as the live
 * economy spec; mockup prices in the reference images are placeholders). */
window.KHM_CATALOG = {
  fx: [
    { sku: 'laugh',   name: 'ضحكة الأمير',   price: 5,  art: 'effects/laugh' },
    { sku: 'shock',   name: 'صدمة',          price: 5,  art: 'effects/shock' },
    { sku: 'hearts',  name: 'قلوب',          price: 5,  art: 'effects/hearts' },
    { sku: 'punch',   name: 'قفاز ملاكمة',   price: 10, art: 'effects/punch' },
    { sku: 'tomato',  name: 'طماطم',         price: 10, art: 'effects/tomato' },
    { sku: 'freeze',  name: 'تجميد',         price: 15, art: 'effects/freeze' },
    { sku: 'wave',    name: 'رشة ماء',       price: 15, art: 'effects/wave' },
    { sku: 'chicken', name: 'فرخة طايرة',    price: 15, art: 'effects/chicken' },
    { sku: 'bomb',    name: 'قنبلة كروم',    price: 20, art: 'effects/bomb' },
    { sku: 'dragon',  name: 'تنين أخضر',     price: 25, art: 'effects/dragon' }
  ],
  bundles: { 1: 100, 5: 95, 10: 90, 25: 85 },
  avatars: [
    { sku: 'avatar_prince', name: 'أفاتار الأمير', price: 500, art: 'avatars/avatar-prince' },
    { sku: 'avatar_king',   name: 'أفاتار الملك',  price: 800, art: 'prince/champion' },
    { sku: 'ring_silver',   name: 'إطار فضي متحرك', price: 500, art: 'royal/tier-silver' },
    { sku: 'ring_gold',     name: 'إطار ذهبي متحرك', price: 1200, art: 'royal/tier-gold' }
  ],
  themes: [
    { sku: 'cards_royal', name: 'ورق ملكي',        price: 1500, art: 'props/badge-cards' },
    { sku: 'table_night', name: 'ترابيزة ليل القاهرة', price: 1000, art: 'backgrounds/cairo-night-preview' },
    { sku: 'theme_cafe',  name: 'ثيم القهوة',      price: 2500, art: 'backgrounds/cafe-extension' },
    { sku: 'theme_palace', name: 'ثيم قصر الأمير', price: 5000, art: 'backgrounds/palace-preview' },
    { sku: 'theme_dragon', name: 'ثيم التنين الأسطوري', price: 8000, art: 'effects/dragon' }
  ],
  royal: {
    50:   { name: 'فضي',     played: 3,   wins: 0,   winRank: 6,  xp: 15, art: 'royal/tier-silver' },
    200:  { name: 'ذهبي',    played: 0,   wins: 10,  winRank: 9,  xp: 20, art: 'royal/tier-gold' },
    500:  { name: 'ماسي',    played: 0,   wins: 30,  winRank: 12, xp: 25, art: 'royal/tier-diamond' },
    1000: { name: 'أسطوري',  played: 0,   wins: 100, winRank: 16, xp: 35, art: 'royal/tier-legendary' }
  },
  memberships: {
    weekly:  { days: 7,  coins: 100, egp: 29.99,  discount: 0,  frame: 'avatars/frame-weekly',  name: 'الأمير الفضي' },
    monthly: { days: 30, coins: 400, egp: 89.99,  discount: 15, frame: 'avatars/frame-monthly', name: 'الملك الذهبي' }
  },
  adfree: { egp: 149.99 },
  packs: {
    coins250:  { coins: 250,  egp: 19.99 },
    coins700:  { coins: 700,  egp: 39.99 },
    coins1500: { coins: 1500, egp: 79.99 },
    coins3500: { coins: 3500, egp: 149.99 },
    coins8000: { coins: 8000, egp: 299.99 }
  },
  tournaments: {
    create: { 4: 150, 8: 250, 16: 400, 32: 600, 64: 1000 },
    official: { daily: 20, weekly: 50, monthly: 100, prince: 200, free: 0 }
  }
};

// Original table reactions restored alongside the cinematic editions.
// v153: each visual edition has a distinct paid stock SKU. Native rendering
// uses renderSku only; never use renderSku to purchase or consume stock.
(function(){
  var classic={dragon:'تنين ناري',wave:'موجة',tomato:'طماطم',bomb:'قنبلة',chicken:'فرخة',freeze:'تجميد',punch:'بوكس',hearts:'قلوب'};
  var old=window.KHM_CATALOG.fx.filter(function(f){return classic[f.sku];}).map(function(f){
    return {sku:'classic_'+f.sku,renderSku:f.sku,name:classic[f.sku]+' (الأصلي)',price:f.price,art:f.art,edition:'classic'};
  });
  window.KHM_CATALOG.fx.forEach(function(f){if(classic[f.sku])f.edition='cinematic';});
  window.KHM_CATALOG.fx.push.apply(window.KHM_CATALOG.fx,old);
})();
