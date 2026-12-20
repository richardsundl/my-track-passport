import {EVENT_CONFIG,competitionImplementGrams} from "./visits/visit-domain.mjs";
import {todayString} from "./shared/formatters.mjs";

export const categories = Object.entries({...EVENT_CONFIG.track.categories,...EVENT_CONFIG.field.categories})
  .filter(([key])=>key!=="relay").map(([key,item])=>[key,item.label]);
export const labels = {short:"Short Hurdle Height",long:"Long Hurdle Height",sc:"Steeplechase Barrier Height",
  sp:"Shot Put Weight",dt:"Discus Weight",jt:"Javelin Weight",ht:"Hammer Weight"};
export const keys=Object.keys(labels);
export const vector=values=>Object.fromEntries(keys.map((k,i)=>[k,values[i]??null]));
export const senior=vector(["1.067 m","0.914 m","0.914 m","7.26 kg","2 kg","800 g","7.26 kg"]);
export const empty=()=>({identityHistory:{gender:false,birthDate:false},name:null,gender:null,birthDate:null,primary:null,other:[],equipment:vector([]),adopted:null,review:null});
export const effective=p=>p.adopted??senior;

export function kg(grams){
  return String(grams/1000n)+("."+String(grams%1000n).padStart(3,"0")).replace(/0+$/,"").replace(/\.$/,"");
}
export function customWeight(text){
  if(typeof text!=="string"||!/^\d+(?:\.\d+)?$/.test(text.trim()))return null;
  const grams=competitionImplementGrams(text.trim()+" kg");
  return grams>0n?kg(grams)+" kg":null;
}
const throwingKeys={sp:"Shot put",dt:"Discus",jt:"Javelin",ht:"Hammer"};
export function presets(k){
  if(k==="sc")return EVENT_CONFIG.rules.steeplechaseHeights;
  if(k==="short"||k==="long")return EVENT_CONFIG.rules.hurdleHeights;
  return EVENT_CONFIG.field.categories.throwing.events[throwingKeys[k]].implementWeights;
}
function invalidPreset(k){
  throw Object.assign(Error("Profile: "+labels[k]+" must use a listed preset. Custom equipment is allowed only in competition records."),{code:"PROFILE_PRESET"});
}
export function unit(k,value){
  if(value==="")return null;
  return presets(k).find(item=>numberText(item)===value)??invalidPreset(k);
}
export const numberText=v=>!v?"":/g$/.test(v)?kg(competitionImplementGrams(v)):v.replace(/ m$/,"");
export function validDate(s){
  if(typeof s!=="string"||!/^\d{4}-\d\d-\d\d$/.test(s))return false;
  const [y,m,d]=s.split("-").map(Number);
  return y>0&&d>0&&d<=[0,31,y%4===0&&(y%100!==0||y%400===0)?29:28,31,30,31,30,31,31,30,31,30,31][m];
}
export const canonical=v=>JSON.stringify(v,(_,x)=>x&&typeof x==="object"&&!Array.isArray(x)?
  Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const exact=(v,fields)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===fields.length&&fields.every(k=>Object.hasOwn(v,k));
export function validateProfile(p){
  const check=x=>{if(!x)throw Error("Invalid profile")};
  check(exact(p,Object.keys(empty())));
  check(p.name===null||typeof p.name==="string"&&p.name&&p.name.trim()===p.name);
  check([null,"male","female","non-binary"].includes(p.gender));
  check(p.birthDate===null||validDate(p.birthDate)&&p.birthDate<=todayString());
  check(exact(p.identityHistory,["gender","birthDate"]));
  for(const key of ["gender","birthDate"]){
    check(typeof p.identityHistory[key]==="boolean"&&(p[key]===null||p.identityHistory[key]));
  }
  const ids=categories.map(([k])=>k);
  check(Array.isArray(p.other)&&p.other.length<=5&&new Set(p.other).size===p.other.length);
  check(p.primary===null?!p.other.length:ids.includes(p.primary));
  check([...p.other].every(x=>ids.includes(x)&&x!==p.primary));
  check(exact(p.equipment,keys)&&(p.adopted===null||exact(p.adopted,keys)));
  for(const k of keys){
    const value=p.equipment[k];
    const allowed=presets(k);
    if(value!==null&&!allowed.includes(value))invalidPreset(k);
    if(p.adopted&&!allowed.includes(p.adopted[k]))invalidPreset(k);
    check(value===null||p.adopted&&value===p.adopted[k]);
  }
  check(validReview(p));
  return p;
}

// R1 §3. Heights in millimetres, masses in grams. Recommendations only.
const matrix={
  U16:[600,600,762,1000,600,300,2000],
  MU18:[914,838,838,5000,1500,700,5000],
  MU20:[991,914,914,6000,1750,800,6000],
  WU18:[762,762,762,3000,1000,500,3000],
  SW:[838,762,762,4000,1000,600,4000],
  M35:[991,914,838,7260,2000,800,7260],
  M50:[914,838,838,6000,1500,700,6000],
  M60:[838,762,762,5000,1000,600,5000],
  M70:[762,686,762,4000,1000,500,4000],
  M80:[686,686,762,3000,1000,400,3000],
  W40:[762,762,762,4000,1000,600,4000],
  W50:[762,762,762,3000,1000,500,3000],
  W60:[686,686,762,3000,1000,500,3000],
  W75:[686,686,762,2000,750,400,2000]
};
const rows={SM:senior,...Object.fromEntries(Object.entries(matrix).map(([id,values])=>
  [id,vector(values.map((v,i)=>unit(keys[i],i<3?(v/1000).toFixed(3):kg(BigInt(v)))))]))};

function rowFor(gender,group){
  if(!["male","female"].includes(gender))return "SM";
  const male=gender==="male";
  if(group==="U16")return group;
  if(group==="U18")return male?"MU18":"WU18";
  if(group==="U20"&&male)return "MU20";
  const lower=Number(group.slice(1));
  const threshold=(male?[80,70,60,50,35]:[75,60,50,40]).find(n=>n<=lower);
  return threshold?(male?"M":"W")+threshold:male?"SM":"SW";
}

export function recommendation({birthDate,gender},today=todayString()){
  let age=null,group="unknown",display="—";
  if(birthDate){
    const end=Number(today.slice(0,4))-Number(birthDate.slice(0,4));
    age=end-Number(today.slice(5)<birthDate.slice(5));
    const band=5*Math.floor(age/5);
    const prefix=gender==="male"?"M":gender==="female"?"W":"N";
    group=age>=35?prefix+band:end<16?"U16":end<18?"U18":end<20?"U20":"Senior";
    display=group.startsWith("N")?"Masters "+band+"–"+(band+4):group;
  }
  const row=rowFor(gender,group);
  return {age,display,values:rows[row],review:{rules:"2026",group,row,deferred:null}};
}
export const sameDefaults=(a,b)=>keys.every(k=>rows[a][k]===rows[b][k]);
const rank=g=>["unknown","U16","U18","U20","Senior"].indexOf(g)+1||Number(g.slice(1));
function validReview(p){
  const r=p.review;
  if(!r)return r===null&&!p.gender&&!p.birthDate;
  const groupOK=g=>typeof g==="string"&&(!p.birthDate?g==="unknown":
    ["U16","U18","U20","Senior"].includes(g)||
    g.startsWith(p.gender==="male"?"M":p.gender==="female"?"W":"N")&&
    /^[MWN][1-9]\d{1,3}$/.test(g)&&rank(g)>=35&&rank(g)%5===0);
  const d=r.deferred;
  return p.adopted&&exact(r,["rules","group","row","deferred"])&&r.rules==="2026"&&
    groupOK(r.group)&&r.row===rowFor(p.gender,r.group)&&
    (d===null||exact(d,["targetGroup","targetRow","localDay"])&&validDate(d.localDay)&&
      groupOK(d.targetGroup)&&rank(d.targetGroup)>rank(r.group)&&d.targetRow===rowFor(p.gender,d.targetGroup));
}
export function transition(p,today){
  const r=p.review,next=recommendation(p,today);
  if(!r||rank(next.review.group)<=rank(r.group))return null;
  if(r.deferred?.targetGroup===next.review.group&&today<=r.deferred.localDay)return null;
  return next;
}
// Compare the whole draft against the last committed identity, regardless of input order.
export function identityEdit(base,next){
  let first=false,subsequent=false;
  const history={...base.identityHistory};
  for(const key of ["gender","birthDate"]){
    if(base[key]===next[key])continue;
    if(history[key])subsequent=true;
    else first=true;
    if(next[key]!==null)history[key]=true;
  }
  return {history,changed:first||subsequent,automatic:first&&!subsequent};
}
export function mergeDefaults(p,next,dirty,values,update){
  next.adopted={...effective(p)};
  for(const k of keys){
    if(dirty.has(k))next.adopted[k]=next.equipment[k]??values[k];
    else if(update){next.equipment[k]=null;next.adopted[k]=values[k];}
  }
  return next;
}
