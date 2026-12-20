import {createUuidV4} from "../../shared/uuid-v4.mjs";
let page;
export function sourceId() {
  try { return page??=createUuidV4(); } catch { return null; }
}
export function notify(state,operation="create") {
  let channel;
  try {
    channel=new BroadcastChannel("mtp-v21-identity-records");
    channel.postMessage({type:"invalidated",protocol:2,operation,source:sourceId(),
      instanceId:state.instanceId,generation:state.generation,eventId:createUuidV4()});
  } catch { /* Advisory only. */ }
  finally { try {channel?.close();} catch {} }
}