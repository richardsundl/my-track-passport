import {categories,empty,keys,labels,numberText,presets,recommendation,validDate,validateProfile} from "../profile.mjs";
import {todayString} from "../shared/formatters.mjs";

const groups={short:"hurdles",long:"hurdles",sc:"distances",sp:"throwing",dt:"throwing",jt:"throwing",ht:"throwing"};
const title=id=>categories.find(([key])=>key===id)[1];
const spec=v=>numberText(v)+(v.endsWith(" m")?" m":" kg");

export function openSetup(commit){
  const box=document.createElement("dialog");
  box.className="setup";
  box.setAttribute("aria-labelledby","setup-title");
  box.innerHTML=`
    <form novalidate>
      <div class="setup-head"><h2 id="setup-title">Set Up Your Profile</h2>
        <button class="secondary" type="button" data-close>Close</button></div>
      <div class="setup-scroll">
        <p>All fields are optional. You can update your profile at any time from the Profile tab.</p>
        <section><h3>Personal Information</h3>
          <label>User Name<input name="user" autocomplete="off" autofocus></label>
          <div class="setup-grid">
            <label>Gender<select name="gender"><option value="">—</option>
              <option value="male">Male</option><option value="female">Female</option>
              <option value="non-binary">Non-binary</option></select></label>
            <label>Birth Date<input name="birth" type="date"></label>
          </div>
        </section>
        <section><h3>Event Preferences</h3>
          <div class="setup-grid">
            <label>Primary Events<select name="primary"><option value="">—</option></select></label>
            <label>Other Events<select name="other"></select></label>
          </div>
          <ol aria-label="Other events in priority order"></ol>
        </section>
        <section data-equipment hidden><h3>Default Equipment Specifications</h3>
          <div class="setup-grid"></div>
          <button class="secondary" type="button" data-reset>Reset to Recommended Specifications</button>
        </section>
      </div>
      <div class="setup-actions"><span role="status"></span><button type="submit">Save</button></div>
    </form>
    <dialog class="setup-skip" aria-labelledby="skip-title">
      <h3 id="skip-title">Skip profile setup?</h3>
      <p>Any unsaved information will be discarded. You can set up or edit your profile at any time from the Profile tab.</p>
      <button type="button" data-back>Continue Setup</button>
      <button type="button" class="secondary" data-skip>Skip Setup</button>
    </dialog>`;
  const q=s=>box.querySelector(s);
  const form=q("form"),skip=q("dialog"),status=q('[role="status"]');
  const {user,gender,birth,primary,other}=form.elements;
  const equipment=q("[data-equipment]"),list=q("ol");
  const chosen=[],manual=new Map(),fields=new Map();
  let pending=false;
  for(const [id,label] of categories)primary.add(new Option(label,id));
  for(const key of keys){
    const label=document.createElement("label"),select=document.createElement("select");
    label.textContent=labels[key];
    select.name=key;
    for(const value of presets(key))select.add(new Option(spec(value),value));
    select.onchange=()=>manual.set(key,select.value);
    label.append(select,document.createElement("small"));
    equipment.querySelector("div").append(label);
    fields.set(key,select);
  }
  function refresh(){
    const day=todayString();
    // Reassigning max can clear a partially typed native date in Chrome.
    const invalid=birth.validity.badInput||(birth.value&&(!validDate(birth.value)||birth.value>day));
    if(!birth.validity.badInput&&birth.max!==day)birth.max=day;
    const info=invalid?null:recommendation({gender:gender.value||null,birthDate:birth.value||null},day);
    status.textContent=invalid?"Enter a valid birth date no later than today.":"";
    for(const [key,field] of fields){
      if(info)field.value=manual.get(key)??info.values[key];
      field.nextSibling.textContent="Recommended: "+(info?spec(info.values[key]):"—");
    }
    return info;
  }
  function preferences(){
    other.replaceChildren(new Option("Add category…",""));
    for(const [id,label] of categories)
      if(id!==primary.value&&!chosen.includes(id))other.add(new Option(label,id));
    other.disabled=!primary.value||other.options.length===1;
    list.replaceChildren();
    chosen.forEach((id,i)=>{
      const li=document.createElement("li");
      li.textContent=title(id);
      for(const [text,delta,action] of [["↑",-1,"Move up"],["↓",1,"Move down"],["Remove",0,"Remove"]]){
        const button=document.createElement("button");
        button.type="button";
        button.className="secondary";
        button.textContent=text;
        button.setAttribute("aria-label",action+" "+title(id));
        button.disabled=!chosen[i+delta];
        button.onclick=()=>{
          chosen.splice(i,1);
          if(delta)chosen.splice(i+delta,0,id);
          preferences();
          (list.children[i+delta]?.querySelector("button:enabled")??other).focus();
        };
        li.append(button);
      }
      list.append(li);
    });
    const active=new Set([primary.value,...chosen]);
    equipment.hidden=true;
    for(const [key,field] of fields){
      field.parentElement.hidden=!active.has(groups[key]);
      if(!field.parentElement.hidden)equipment.hidden=false;
    }
  }
  primary.onchange=()=>{
    if(!primary.value)chosen.length=0;
    else if(chosen.includes(primary.value))chosen.splice(chosen.indexOf(primary.value),1);
    preferences();
  };
  other.onchange=()=>{if(other.value)chosen.push(other.value);preferences();};
  gender.onchange=birth.oninput=birth.onchange=refresh;
  q("[data-reset]").onclick=()=>{
    if(!refresh())return birth.focus();
    for(const [key,field] of fields)if(!field.parentElement.hidden)manual.delete(key);
    refresh();
  };
  function submit(discard){
    if(pending)return;
    const profile=empty();
    if(!discard){
      const info=refresh();
      if(!info)return birth.focus();
      profile.name=user.value.trim()||null;
      profile.gender=gender.value||null;
      profile.birthDate=birth.value||null;
      profile.identityHistory={gender:!!profile.gender,birthDate:!!profile.birthDate};
      profile.primary=primary.value||null;
      profile.other=[...chosen];
      profile.review=info.review;
      profile.adopted={...info.values};
      for(const [key,value] of manual)profile.equipment[key]=profile.adopted[key]=value;
    }
    try{validateProfile(profile);}catch{status.textContent="Check your profile and try again.";return;}
    if(skip.open)skip.close();
    pending=true;
    form.inert=true;
    status.textContent="Saving…";
    commit(profile);
  }
  form.onsubmit=e=>{e.preventDefault();submit(false);};
  function ask(){if(!pending&&!skip.open)skip.showModal();}
  q("[data-close]").onclick=ask;
  box.oncancel=e=>{if(e.target===box){e.preventDefault();ask();}};
  q("[data-back]").onclick=()=>skip.close();
  q("[data-skip]").onclick=()=>submit(true);
  // Some mobile keyboards resize only the visual viewport.
  const viewport=window.visualViewport;
  function fit(){
    if(!viewport||viewport.scale!==1)return;
    box.style.setProperty("--setup-height",viewport.height+"px");
    box.style.setProperty("--setup-top",viewport.offsetTop+"px");
  }
  viewport?.addEventListener("resize",fit);
  viewport?.addEventListener("scroll",fit);
  fit();
  document.body.append(box);
  preferences();
  refresh();
  box.showModal();
  return {
    retry(reason){
      form.inert=false;
      pending=false;
      status.textContent=reason;
      q('[type="submit"]').focus();
    },
    message(text){status.textContent=text;},
    finish(){
      viewport?.removeEventListener("resize",fit);
      viewport?.removeEventListener("scroll",fit);
      box.close();
      box.remove();
    }
  };
}
