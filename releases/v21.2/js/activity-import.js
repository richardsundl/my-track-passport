// Convert activity files to arrays of GPS points. Coordinates are in degrees.
globalThis.ActivityImport = (() => {
  const children = (node, name) => Array.from(node.children || []).filter(el => el.localName === name);
  const child = (node, name) => children(node, name)[0];
  const value = (node, name) => child(node, name)?.textContent.trim() || '';
  const descendants = (node, name) => Array.from(node.getElementsByTagName('*')).filter(el => el.localName === name);
  const number = v => v === null || v === undefined || String(v).trim() === '' ? NaN : Number(v);
  function date(v) {
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
    if (v === null || v === undefined || String(v).trim() === '') return null;
    const s=String(v).trim();
    const n=/^\d{10}(?:\.\d+)?$/.test(s) ? Number(s)*1000 : /^\d{13}$/.test(s) ? Number(s) : s;
    const d=new Date(n);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  function xmlDocument(text, root) {
    const doc=new DOMParser().parseFromString(text,'application/xml');
    if(doc.querySelector('parsererror') || doc.documentElement.localName!==root) throw new Error(`Invalid ${root.toUpperCase()} file.`);
    return doc;
  }
  function tcx(text, fallback) {
    const doc=xmlDocument(text,'TrainingCenterDatabase');
    const segments=descendants(doc,'Track').map(track=>children(track,'Trackpoint').map(pt=>{
      const pos=child(pt,'Position');
      return {lat:pos?number(value(pos,'LatitudeDegrees')):NaN,lon:pos?number(value(pos,'LongitudeDegrees')):NaN,ele:number(value(pt,'AltitudeMeters')),time:date(value(pt,'Time'))};
    }));
    const activity=descendants(doc,'Activity')[0];
    return {segments,name:activity?value(activity,'Id')||fallback:fallback,type:activity?.getAttribute('Sport')||''};
  }
  function kml(text, fallback) {
    const doc=xmlDocument(text,'kml'),segments=[];
    for(const track of descendants(doc,'Track')) {
      const times=children(track,'when').map(el=>date(el.textContent));
      segments.push(children(track,'coord').map((el,i)=>{const v=el.textContent.trim().split(/\s+/);return {lon:number(v[0]),lat:number(v[1]),ele:number(v[2]),time:times[i]||null};}));
    }
    for(const line of descendants(doc,'LineString')) {
      const coords=value(line,'coordinates').split(/\s+/).filter(Boolean);
      segments.push(coords.map(coord=>{const v=coord.split(',');return {lon:number(v[0]),lat:number(v[1]),ele:number(v[2]),time:null};}));
    }
    const placemark=descendants(doc,'Placemark')[0];
    return {segments,name:placemark?value(placemark,'name')||fallback:fallback,type:''};
  }
  function csvRows(text) {
    text=text.replace(/^\uFEFF/,'');
    const first=text.split(/\r?\n/,1)[0];
    const delimiter=[',','\t',';'].sort((a,b)=>first.split(b).length-first.split(a).length)[0];
    const rows=[];let row=[],field='',quoted=false;
    for(let i=0;i<text.length;i++) {
      const c=text[i];
      if(c==='"') { if(quoted&&text[i+1]==='"'){field+='"';i++;}else quoted=!quoted; }
      else if(!quoted&&c===delimiter){row.push(field);field='';}
      else if(!quoted&&(c==='\n'||c==='\r')){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);if(row.some(v=>v.trim()))rows.push(row);row=[];field='';}
      else field+=c;
    }
    if(quoted)throw new Error('CSV contains an unclosed quoted field.');
    row.push(field);if(row.some(v=>v.trim()))rows.push(row);
    return rows;
  }
  function csv(text,fallback) {
    const rows=csvRows(text), headers=(rows.shift()||[]).map(s=>s.toLowerCase().replace(/[^a-z0-9]/g,''));
    const index=names=>headers.findIndex(h=>names.includes(h));
    const lat=index(['lat','latitude','latitudedegrees','gpslatitude']);
    const lon=index(['lon','lng','long','longitude','longitudedegrees','gpslongitude']);
    const ele=index(['ele','elevation','altitude','altitudem','altitudemeters','elevationm']);
    const time=index(['time','timestamp','datetime','utctime','dateandtime','recordedat']);
    const segment=index(['segment','segmentid','tracksegment']);
    if(lat<0||lon<0) throw new Error('CSV needs latitude and longitude columns (e.g. latitude, longitude, timestamp, elevation).');
    const segments=[];let previous;
    for(const row of rows) {
      const key=segment<0?'':row[segment];
      if(!segments.length||key!==previous){segments.push([]);previous=key;}
      segments[segments.length-1].push({lat:number(row[lat]),lon:number(row[lon]),ele:ele<0?NaN:number(row[ele]),time:time<0?null:date(row[time])});
    }
    return {segments,name:fallback,type:''};
  }
  async function fit(buffer,fallback) {
    if(!globalThis.ActivityFitParser)throw new Error('FIT decoder could not be loaded.');
    const parser=new globalThis.ActivityFitParser({force:false});
    const data=await parser.parseAsync(buffer);
    const records=data.records||[];
    const points=records.map(r=>({lat:number(r.position_lat),lon:number(r.position_long),ele:r.enhanced_altitude??r.altitude??NaN,time:date(r.timestamp)}));
    return {segments:[points],name:fallback,type:data.sessions?.[0]?.sport||''};
  }
  async function read(file) {
    const ext=file.name.split('.').pop().toLowerCase(),fallback=file.name.replace(/\.[^.]+$/,'');
    if(ext==='fit')return fit(await file.arrayBuffer(),fallback);
    if(!['gpx','tcx','kml','csv'].includes(ext))throw new Error('Choose a FIT, TCX, GPX, KML or CSV file.');
    const text=await file.text();
    if(ext==='gpx')return {gpx:text};
    if(ext==='tcx')return tcx(text,fallback);
    if(ext==='kml')return kml(text,fallback);
    return csv(text,fallback);
  }
  return {read};
})();
