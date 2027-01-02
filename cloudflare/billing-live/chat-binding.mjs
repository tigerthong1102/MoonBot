import {createHash} from 'node:crypto';

// Opaque equality tags keep transcripts in one signed-in client and one paid
// period. They never authorize spending. The ledger checks ownership again.
const tag=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const periodTag=id=>tag(['paid-period',id]);
export function chatBinding(via,owner,period){
  if(!['app','purchase','native'].includes(via))throw Error('identity');
  return period ? tag(['plan-chat-v2',via,owner,period]) : tag(['plan-chat-v1',via,owner]);
}
