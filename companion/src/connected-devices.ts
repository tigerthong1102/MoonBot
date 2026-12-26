import {randomUUID} from "node:crypto";
/** Count live authenticated event streams per device. A phone may briefly
 * overlap old and replacement streams while changing routes, so presence is a
 * reference count rather than a boolean. */
export function createConnectedDeviceTracker() {
  interface ConnectedStream {
    closed: boolean;
    greeted:boolean;
    epoch:string;
    terminate: () => void;
  }

  const streams = new Map<string, Set<ConnectedStream>>();

  const open = (deviceId: string, terminate: () => void = () => {}) => {
    const active = streams.get(deviceId) ?? new Set<ConnectedStream>();
    const stream = { closed: false, terminate, greeted:false, epoch:randomUUID() };
    for(const existing of active)existing.epoch=randomUUID();
    active.add(stream);
    streams.set(deviceId, active);
    const close=() => {
      if (stream.closed) return;
      stream.closed = true;
      const current = streams.get(deviceId);
      current?.delete(stream);
      if (current?.size === 0) streams.delete(deviceId);
      else for(const remaining of current??[])remaining.epoch=randomUUID();
    };
    return Object.assign(close,{hello:()=>{if(!stream.closed&&!stream.greeted){stream.greeted=true;stream.epoch=randomUUID();}}});
  };

  const ids = (): string[] => [...streams.keys()];

  const disconnect = (deviceId: string): boolean => {
    const active = streams.get(deviceId);
    if (!active) return false;
    // Remove presence before terminating sockets. Their close handlers call
    // the per-stream cleanup again, which must be an idempotent no-op.
    streams.delete(deviceId);
    for (const stream of active) {
      if (stream.closed) continue;
      stream.closed = true;
      try {
        stream.terminate();
      } catch {
      }
    }
    return true;
  };

  const reviewEpochs=()=>{
    const result:{device:string;epoch:string}[]=[];
    for(const [device,active] of streams){if(active.size!==1)continue;const s=[...active][0];if(s?.greeted&&!s.closed)result.push({device,epoch:s.epoch});}
    return result;
  };
  return Object.freeze({ open, ids, disconnect,reviewEpochs });
}
