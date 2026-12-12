import { createClient } from "@supabase/supabase-js";
import fs from "fs";
for (const line of fs.readFileSync(".env.local","utf8").split(/\n/)) {
  const t=line.trim(); if(!t||t.startsWith("#")) continue; const i=t.indexOf("="); if(i<0) continue;
  const k=t.slice(0,i).trim(); const v=t.slice(i+1).trim().replace(/^['"]|['"]$/g,""); if(!process.env[k]) process.env[k]=v;
}
const supabase=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}});
const BRANDS=[[/\b(apple|iphone|ipad|macbook|airpods|imac)\b/iu,"apple"],[/\b(samsung|galaxy)\b/iu,"samsung"],[/\b(xiaomi|redmi|poco)\b/iu,"xiaomi"],[/\b(huawei|honor)\b/iu,"huawei"],[/\b(oppo)\b/iu,"oppo"],[/\b(realme)\b/iu,"realme"],[/\b(nokia)\b/iu,"nokia"],[/\b(lg)\b/iu,"lg"],[/\b(sony|playstation|ps5|ps4)\b/iu,"sony"],[/\b(lenovo|thinkpad)\b/iu,"lenovo"],[/\b(hp|hewlett)\b/iu,"hp"],[/\b(dell)\b/iu,"dell"],[/\b(asus)\b/iu,"asus"],[/\b(acer)\b/iu,"acer"],[/\b(anker)\b/iu,"anker"],[/\b(jbl)\b/iu,"jbl"],[/\b(canon)\b/iu,"canon"],[/\b(bosch)\b/iu,"bosch"],[/\b(toshiba)\b/iu,"toshiba"],[/\b(fresh)\b/iu,"fresh"],[/\b(tornado)\b/iu,"tornado"],[/\b(zanussi)\b/iu,"zanussi"],[/\b(haier)\b/iu,"haier"],[/\b(midea)\b/iu,"midea"],[/\b(sharp)\b/iu,"sharp"],[/\b(philips)\b/iu,"philips"],[/\b(panasonic)\b/iu,"panasonic"]];
const TYPES=[["washing-machine",/\b(washing machine|washer)\b/iu],["refrigerator",/\b(refrigerator|fridge)\b/iu],["microwave",/\bmicrowave\b/iu],["tv",/\b(tv|television|smart tv)\b/iu],["ac",/\b(ac|air conditioner)\b/iu],["vacuum",/\bvacuum\b/iu]];
const NOISE=/\b(new|original|genuine|official|authentic|free|shipping|delivery|offer|sale|discount|best|price|buy|shop|limited|stock|warranty|guarantee|for|with|the|and|edition|global|version|unlocked|dual|sim|mobile|phone|smartphone|case|cover)\b/giu;
const SPECS=[/\b\d{1,3}\s*gb\s*(?:ram|memory)\b/giu,/\b(?:ram|memory)\s*[:=]?\s*\d{1,3}\s*gb\b/giu,/\b(?:single|dual|triple|quad)[\s-]*sim\b/giu,/\bsim\s*(?:free|slot|tray|only)\b/giu,/\b(?:5g|4g|lte|volte|5g\s*nr|wifi)\b/giu,/\b(?:middle[\s-]*east|mena|uae|ksa|saudi|gcc|usa|us)\s*(?:version|edition|variant)\b/giu,/\b(?:international|global|local|regional)\s*(?:version|edition|variant)?\b/giu,/\b\d{1,2}\s*(?:year|yr|month|mo|week|wk|day)s?\s*(?:warranty|guarantee)\b/giu,/\b(?:official|local|manufacturer|seller|shop)\s*(?:warranty|guarantee)\b/giu];
function stripSpecs(s){let t=s; for(const re of SPECS) t=t.replace(re," "); return t;}
function norm(s){return stripSpecs(String(s||"").normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toLowerCase()).replace(/[^\p{L}\p{N}\s.+-]/gu," ").replace(NOISE," ").replace(/\s+/g," ").trim();}
function modelKey(title){const t=norm(title); if(!t) return null; let brand=""; for(const [re,b] of BRANDS){re.lastIndex=0; if(re.test(t)){brand=b;break;}} let model=""; let m=t.match(/\b(?:iphone)\s*([0-9]{1,2})?\s*(pro max|pro|plus|mini)?/iu); if(m) model=`iphone-${m[1]||""}${m[2]?`-${m[2].replace(/\s+/g,"-")}`:""}`.replace(/-+/g,"-").replace(/^-|-$/g,"");
if(!model){m=t.match(/\b(?:galaxy)\s*([aszm][0-9]{1,3}|note\s*[0-9]{1,2}|[0-9]{1,3})\s*(ultra|plus|fe)?/iu); if(m) model=`galaxy-${String(m[1]).replace(/\s+/g,"-")}${m[2]?`-${m[2]}`:""}`;}
if(!model&&/\bmacbook\b/u.test(t)){m=t.match(/\b(?:macbook)\s*(pro|air)?(?:\s*m([1234]))?/iu); model=`macbook${m?.[1]?`-${m[1]}`:""}${m?.[2]?`-m${m[2]}`:""}`;}
if(!model&&/\bipad\b/u.test(t)){m=t.match(/\b(?:ipad)\s*(pro|air|mini)?\s*([0-9]{1,2})?/iu); model=`ipad${m?.[1]?`-${m[1]}`:""}${m?.[2]?`-${m[2]}`:""}`.replace(/-+$/,"")||"ipad";}
if(!model&&/\bairpods\b/u.test(t)){m=t.match(/\b(?:airpods)\s*(pro|max)?\s*([0-9])?/iu); model=`airpods${m?.[1]?`-${m[1]}`:""}${m?.[2]?`-${m[2]}`:""}`.replace(/-+$/,"")||"airpods";}
if(!model){m=t.match(/\b([a-z]{1,5}[- ]?\d{2,6}[a-z0-9-]{0,10})\b/iu); if(m) model=m[1].replace(/\s+/g,"-").toLowerCase();}
if(!model) return null;
let type=""; for(const [name,re] of TYPES){re.lastIndex=0; if(re.test(t)){type=name;break;}}
const storage=/^(iphone|ipad|galaxy|macbook|airpods)/.test(model)||type==="tablet"||type==="laptop";
const capRe=storage?/\b(\d{1,4})\s*(tb|gb)\b/iu:/\b(\d{1,4})\s*(tb|gb|mah|l|liter|litre|ltr|kg|inch|in|"|cm|w|watt)\b/iu;
const capM=t.match(capRe);
const cap=capM?`${capM[1]}${({liter:"l",litre:"l",ltr:"l",inch:"in",'"':"in",watt:"w"})[capM[2].toLowerCase()]||capM[2].toLowerCase()}`:"";
const parts=[brand,model,cap].filter(Boolean); return parts.join("-").replace(/-+/g,"-");}
async function run(){
  const {error:colErr}=await supabase.from("lowest_prices_today").select("model_key").limit(1);
  if(colErr && /model_key/.test(colErr.message)){console.log("model_key missing"); process.exit(1);}
  let scanned=0, updated=0; const samples=[];
  for(;;){
    const {data,error}=await supabase.from("lowest_prices_today").select("id,product_name").is("model_key",null).limit(1000);
    if(error){console.error("read_error",error.message); break;}
    if(!data||data.length===0) break;
    const rows=data.map(r=>({id:r.id,key:modelKey(r.product_name),name:r.product_name}));
    for(const r of rows){scanned++; if(r.key&&samples.length<8) samples.push({name:String(r.name||"").slice(0,70),key:r.key});}
    const withKey=rows.filter(r=>r.key); const noKey=rows.filter(r=>!r.key);
    for(let i=0;i<withKey.length;i+=25){const chunk=withKey.slice(i,i+25); const res=await Promise.all(chunk.map(u=>supabase.from("lowest_prices_today").update({model_key:u.key}).eq("id",u.id))); for(const r of res){if(!r.error) updated++;}}
    for(let i=0;i<noKey.length;i+=50){const chunk=noKey.slice(i,i+50); await Promise.all(chunk.map(u=>supabase.from("lowest_prices_today").update({model_key:""}).eq("id",u.id)));}
    console.log(`batch scanned=${scanned} updated=${updated} fetched=${data.length}`);
    if(scanned>40000){console.log("safety cap"); break;}
  }
  console.log(`DONE scanned=${scanned} updated=${updated}`);
  console.log("SAMPLES="+JSON.stringify(samples));
}
run().catch(e=>{console.error(e); process.exit(1);});
