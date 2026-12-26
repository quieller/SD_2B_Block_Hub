// A QR round trip replaces an internet signaling service. Only a data channel is negotiated.
import {pack,unpack,requireValid,MAX_PACKET} from "./nearby-data.mjs";

const prefix="2BL1:";
export const isLink = text=>text.startsWith(prefix);
const timeoutMessage="No connection. Check that both devices are on the same hotspot, allow local network access and try again.";
export async function signal(code,role,token) {
  requireValid(isLink(code),"Scan the other device’s 2BYTE connection code.");
  const [type,mode,key,sdp]=await unpack(code.slice(prefix.length),16384);
  requireValid(type===role && ["battle","file"].includes(mode) && /^[0-9a-f]{16}$/.test(key) &&
    (!token || token===key),"This code is for another connection. Scan the current "+role+".");
  const lines=typeof sdp==="string" ? sdp.split(/\r?\n/).filter(line=>line.startsWith("m=")) : [];
  requireValid(lines.length===1 && lines[0].startsWith("m=application ") && sdp.includes("webrtc-datachannel"));
  return {mode,key,description:{type:role==="invite"?"offer":"answer",sdp}};
}

export class Link {
  constructor(mode,fail) {
    requireValid(window.RTCPeerConnection,"This browser doesn’t support hotspot connections. Use a current browser.");
    this.pc=new RTCPeerConnection({iceServers:[]});
    this.mode=mode;
    this.fail=fail;
    this.pc.onconnectionstatechange=()=>{
      if(this.pc.connectionState==="failed") this.stop(timeoutMessage);
    };
    this.timer=setTimeout(()=>this.stop("Code expired. Start again with a new code."),120000);
  }
  stop(reason) {
    if(this.closed) return;
    this.closed=true;
    clearTimeout(this.timer);
    this.pc.close();
    if(reason) this.fail(reason);
  }
  bind(channel) {
    if(this.channel || channel.label!=="2byte-v1") return channel.close();
    this.channel=channel;
    channel.binaryType="arraybuffer";
    channel.onopen=()=>{
      if(this.closed) return;
      clearTimeout(this.timer);
      this.onopen?.();
    };
    channel.onclose=()=>this.stop("The other device disconnected.");
    channel.onerror=()=>this.stop(timeoutMessage);
    channel.onmessage=event=>{
      try {
        const value=event.data;
        if (typeof value==="string") {
          requireValid(value.length<=60000);
          this.message(JSON.parse(value));
        } else {
          requireValid(this.mode==="file" && value.byteLength>0 && value.byteLength<=16384);
          this.chunk(value);
        }
      } catch { this.stop("Unexpected data from the other device."); }
    };
  }
  send(value) {
    if(this.channel?.readyState!=="open") return false;
    try { this.channel.send(JSON.stringify(value)); return true; }
    catch { this.stop("The connection closed. Please try again."); return false; }
  }
  async local(role) {
    const pc=this.pc;
    await pc.setLocalDescription(role==="invite"?await pc.createOffer():await pc.createAnswer());
    // Wait for all local addresses so no more signaling is needed after the scan.
    if(pc.iceGatheringState!=="complete") await new Promise(resolve=>{
      const done=()=>{
        clearTimeout(timer);
        pc.removeEventListener("icegatheringstatechange",change);
        resolve();
      };
      const change=()=>{if(pc.iceGatheringState==="complete") done();};
      const timer=setTimeout(done,4500);
      pc.addEventListener("icegatheringstatechange",change);
    });
    requireValid(!this.closed && pc.localDescription?.sdp.includes("a=candidate:"),
      "No local connection found. Enable Wi-Fi or a hotspot, then try again.");
    return prefix+pack([role,this.mode,this.key,pc.localDescription.sdp]);
  }
  invite() {
    this.key=Array.from(crypto.getRandomValues(new Uint8Array(8)),b=>b.toString(16).padStart(2,"0")).join("");
    this.bind(this.pc.createDataChannel("2byte-v1"));
    return this.local("invite");
  }
  async reply(invite) {
    this.key=invite.key;
    this.pc.ondatachannel=e=>this.bind(e.channel);
    await this.pc.setRemoteDescription(invite.description);
    return this.local("reply");
  }
  async connect(reply) {
    requireValid(reply.key===this.key && reply.mode===this.mode);
    await this.pc.setRemoteDescription(reply.description);
    if(this.channel.readyState!=="open") {
      clearTimeout(this.timer);
      this.timer=setTimeout(()=>this.stop(timeoutMessage),20000);
    }
  }
  sendFile(data,progress) {
    const channel=this.channel;
    let offset=0;
    const pump=()=>{
      try {
        while(offset<data.length && channel.bufferedAmount<256*1024) {
          const chunk=data.subarray(offset,offset+16384);
          channel.send(chunk);
          offset+=chunk.length;
        }
        progress(offset/data.length);
        if (offset===data.length) channel.onbufferedamountlow=null;
      } catch { this.stop("Transfer interrupted. Try sharing again."); }
    };
    channel.bufferedAmountLowThreshold=65536;
    channel.onbufferedamountlow=pump;
    this.send({size:data.length});
    pump();
  }
  receiveFile(progress,complete) {
    let data,offset=0;
    this.message=msg=>{
      requireValid(!data && Number.isInteger(msg.size) && msg.size>0 && msg.size<=MAX_PACKET);
      data=new Uint8Array(msg.size);
    };
    this.chunk=chunk=>{
      requireValid(data && offset+chunk.byteLength<=data.length);
      data.set(new Uint8Array(chunk),offset);
      offset+=chunk.byteLength;
      progress(offset/data.length);
      if(offset===data.length) {
        complete(data);
        this.send({received:true});
      }
    };
  }
}
