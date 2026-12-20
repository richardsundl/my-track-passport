import {sameDefaults,identityEdit,presets,recommendation,transition,mergeDefaults,empty,effective,keys,labels,unit,numberText,categories,validDate,validateProfile} from "../profile.mjs";
import {todayString} from "../shared/formatters.mjs";
import {saveProfile,sameProfile} from "./profile-write.mjs";

let saved=empty();
export const committedProfile=()=>structuredClone(saved);
const category=k=>categories.find(([id])=>id===k)?.[1]??"—";
const gender={male:"Male",female:"Female","non-binary":"Non-binary"};
const dateText=s=>s?s.split("-").reverse().join("-"):"";
const options=items=>items.map(([id,label])=>`<option value="${id}">${label}</option>`).join("");
const measure=k=>["short","long","sc"].includes(k)?"m":"kg";

export function mountProfile(context){
  const panel=document.querySelector(".profile-page");
  let meta,base,draft,busy=false,blocked=false;
  const dirty=new Set();
  const q=s=>panel.querySelector(s);
  const val=k=>q("#pf-"+k);
  const say=text=>q(".pf-message").textContent=text;
  const active=()=>panel.classList.contains("active-page");
  function readDate(){
    const field=val("birthDate");
    const iso=field.value;
    // A partially edited native date can expose an empty value.
    if(field.validity.badInput||(iso&&(!validDate(iso)||iso>todayString())))
      throw Error("Enter a valid birth date no later than today.");
    return iso||null;
  }
  function render(){
    const p=draft??saved;
    const field=(k,label,control="")=>`<label>${label}${draft&&control?control:`<strong id="pf-${k}"></strong>`}</label>`;
    const select=(k,items)=>`<select id="pf-${k}"><option value="">—</option>${options(items)}</select>`;
    panel.innerHTML=`<div class="pf-head"><h2>Profile</h2><button type="button" class="pf-edit">${draft?"Cancel":"Edit"}</button></div>
    <form novalidate>
    <section><h3>Personal Information</h3><div class="pf-grid">
    ${field("name","User Name",'<input id="pf-name" autocomplete="off">')}
    ${field("gender","Gender",select("gender",Object.entries(gender)))}
    ${field("birthDate","Birth Date",'<input id="pf-birthDate" type="date">')}
    ${field("age","Age")}${field("group","Age Group")}</div></section>
    <section><h3>Event Preferences</h3>
    ${field("primary","Primary Event Category",select("primary",categories))}
    <label>Other Event Categories${draft?'<select id="pf-add"></select>':""}</label>
    <ol id="pf-list"></ol></section>
    <section><h3>Default Equipment Specifications</h3>
    <div class="pf-grid">${keys.map(k=>field(k,labels[k]+" ("+measure(k)+")",`<select id="pf-${k}">${options(presets(k).map(v=>[numberText(v),numberText(v)]))}</select>`)+"" ).join("")}</div>
    <div class="pf-reset"></div></section>
    <p role="status" class="pf-message"></p>
    ${draft?'<button class="pf-save">Save</button> <button class="secondary pf-cancel" type="button">Cancel</button>':""}</form>`;
    const values={name:p.name,gender:draft?p.gender:gender[p.gender],birthDate:draft?p.birthDate:dateText(p.birthDate),
      primary:draft?p.primary:category(p.primary)};
    for(const k of keys){
      values[k]=numberText(effective(p)[k]);
      val(k).after(document.createElement("small"));
    }
    for(const [k,v] of Object.entries(values)){
      if(draft)val(k).value=v??"";
      else val(k).textContent=v||"—";
    }
    val("age").textContent=val("group").textContent="—";
    function preferences(){
      const list=val("list");
      list.replaceChildren();
      if(!draft&&!p.other.length)list.textContent="—";
      p.other.forEach((id,i)=>{
        const li=document.createElement("li");
        li.textContent=category(id);
        if(draft)for(const [action,delta] of [["↑",-1],["↓",1],["Remove",0]]){
          const btn=document.createElement("button");
          btn.type="button";btn.textContent=action;
          btn.setAttribute("aria-label",({ "↑":"Move up","↓":"Move down",Remove:"Remove"})[action]+" "+category(id));
          btn.disabled=!p.other[i+delta];
          btn.onclick=()=>{
            p.other.splice(i,1);
            if(delta)p.other.splice(i+delta,0,id);
            preferences();
            (list.children[i+delta]?.querySelector("button:enabled")??val("add")).focus();
          };
          li.append(btn);
        }
        list.append(li);
      });
      if(draft){
        val("add").innerHTML='<option value="">Add category…</option>'+options(categories.filter(([id])=>id!==p.primary&&!p.other.includes(id)));
        val("add").disabled=!p.primary||p.other.length>=5;
      }
    }
    preferences();
    preview();
    q(".pf-edit").onclick=()=>{
      if(busy||blocked)return;
      dirty.clear();
      base=meta;
      draft=draft?null:structuredClone(saved);
      render();
      (draft?val("name"):q(".pf-edit")).focus();
    };
    if(!draft)return;
    val("gender").onchange=val("birthDate").oninput=val("birthDate").onchange=preview;
    q(".pf-reset").innerHTML='<button type="button" class="secondary">Reset to Recommended Specifications</button>';
    q(".pf-reset button").onclick=()=>{
      const info=preview();
      if(!info)return say("Check the birth date first.");
      for(const k of keys){val(k).value=numberText(info.values[k]);dirty.add(k);}
      preview();
    };
    q(".pf-cancel").onclick=q(".pf-edit").onclick;
    val("primary").onchange=()=>{
      p.primary=val("primary").value||null;
      p.other=p.primary?p.other.filter(id=>id!==p.primary):[];
      preferences();
    };
    val("add").onchange=()=>{if(val("add").value)p.other.push(val("add").value);preferences();};
    for(const k of keys)val(k).onchange=()=>{dirty.add(k);preview();};
    q("form").onsubmit=async e=>{
      e.preventDefault();
      if(busy||blocked)return;
      busy=true;
      const form=q("form");
      try{
        const next={...p,name:val("name").value.trim()||null,gender:val("gender").value||null,
          birthDate:readDate(),equipment:{...p.equipment},adopted:{...effective(p)}};
        for(const k of dirty){
          next.equipment[k]=unit(k,val(k).value);
        }
        const day=todayString(),info=recommendation(next,day);
        const identity=identityEdit(p,next);
        next.identityHistory=identity.history;
        let answer=identity.automatic?"update":"keep";
        if(identity.changed&&!identity.automatic&&!sameDefaults(recommendation(p,day).review.row,info.review.row)){
          answer=await confirmDefaults(info);
          if(!["keep","update"].includes(answer))return;
        }
        if(identity.changed||!p.review)next.review=info.review;
        mergeDefaults(p,next,dirty,info.values,answer==="update");
        validateProfile(next);
        form.inert=true;
        await saveProfile(context,base,next,()=>todayString()===day);
        draft=null;
        render();
        say("Profile saved.");
      }catch(error){
        blocked=!!error.review;
        say(error.message);
        q(".pf-message").scrollIntoView({block:"nearest"});
      }finally{busy=false;form.inert=blocked;}
    };
  }

  let dialog,checking=false;
  function confirmDefaults(next,age=false){
    return new Promise(resolve=>{
      const box=document.createElement("dialog");
      dialog=box;
      box.className="pf-dialog";
      box.setAttribute("aria-labelledby","pf-title");
      box.innerHTML=`<form method="dialog"><h3 id="pf-title">${age?"New age group · "+next.display:"Update equipment defaults?"}</h3>
        <p>Current defaults → recommended values. Bold rows differ.</p>
        ${keys.map(k=>{
          const a=numberText(effective(saved)[k]),b=numberText(next.values[k]);
          const fixed=!age&&dirty.has(k);
          return `<p style="font-weight:${a===b?400:700}">${labels[k]}<br>${a} → ${b} ${measure(k)}
            ${fixed?" · Your edit takes priority":""}</p>`;
        }).join("")}
        <button value="update">Update Equipment Defaults</button>
        <button value="keep" class="secondary">Keep Current Defaults</button>
        <button value="cancel" class="secondary">${age?"Remind me tomorrow":"Cancel"}</button></form>`;
      document.body.append(box);
      box.onclose=()=>{box.remove();dialog=null;resolve(box.returnValue);};
      box.showModal();
    });
  }
  async function checkAge(){
    if(checking||!meta||draft||blocked||busy||!active()||document.hidden||!context.ready()||!navigator.locks)return;
    checking=true;
    try{
      await navigator.locks.request("mtp:profile:review:"+meta.instanceId,{ifAvailable:true},async lock=>{
        if(!lock||draft||!active())return;
        const day=todayString(),target=transition(saved,day);
        if(!target)return;
        const previous=meta;
        const guard=()=>todayString()===day&&active()&&!draft&&sameProfile(previous,meta);
        const current=await context.read();
        try{
          if(current.state!=="READ_ONLY"||!sameProfile(previous,current.metadata)||!guard())return;
        }finally{current.close();}
        const changed=!sameDefaults(target.review.row,saved.review.row);
        const answer=changed?await confirmDefaults(target,true):"keep";
        if(!guard()||answer==="stale")return;
        const next=structuredClone(saved);
        if(answer==="keep"||answer==="update"){
          next.review=target.review;
          if(answer==="update")mergeDefaults(saved,next,new Set(),target.values,true);
        }else next.review.deferred={localDay:day,targetGroup:target.review.group,targetRow:target.review.row};
        busy=true;
        await saveProfile(context,previous,next,guard);
      });
    }catch(error){blocked=!!error.review;say(error.message);}
    finally{checking=false;busy=false;}
  }
  let today=todayString();
  function refreshDay(){
    if(!meta||blocked)return;
    if(today!==todayString()){
      today=todayString();
      dialog?.close("stale");
      if(!draft)render();
      else preview();
    }
    setTimeout(checkAge,100);
  }
  function preview(){
    if(draft)val("birthDate").max=todayString();
    try{
      const current=draft?{gender:val("gender").value||null,birthDate:readDate()}:saved;
      const info=recommendation(current);
      const defaults=draft&&identityEdit(draft,current).automatic?info.values:effective(draft??saved);
      val("age").textContent=info.age??"—";
      val("group").textContent=info.display;
      for(const k of keys){
        const suffix=" "+measure(k);
        if(draft&&!dirty.has(k))val(k).value=numberText(defaults[k]);
        const shown=draft?val(k).value:numberText(defaults[k]);
        val(k).nextSibling.textContent="Effective: "+shown+suffix+
          " · Recommended: "+numberText(info.values[k])+suffix;
      }
      return info;
    }catch{
      val("age").textContent=val("group").textContent="—";
      for(const k of keys)val(k).nextSibling.textContent="Effective: "+val(k).value+" "+measure(k)+" · Recommended: —";
      return null;
    }
  }
  panel.addEventListener("profile-show",refreshDay);
  document.addEventListener("visibilitychange",refreshDay);
  window.addEventListener("focus",refreshDay);
  // Re-evaluate after a local midnight or a device time-zone change.
  setInterval(()=>{if(active()&&todayString()!==today)refreshDay();},1000);
  function receive(snapshot){
    const changed=!meta||!sameProfile(snapshot.metadata,meta);
    meta=snapshot.metadata;
    saved=structuredClone(snapshot.evidence.profiles[0].value);
    if(!changed||blocked)return;
    dialog?.close("stale");
    setTimeout(checkAge,200);
    if(!draft)render();
    else if(!busy&&!blocked)say("Profile changed in another tab. Cancel to review the latest values.");
  }
  window.addEventListener("beforeunload",event=>{if(draft&&!blocked){event.preventDefault();event.returnValue=true;}});
  return {receive};
}
