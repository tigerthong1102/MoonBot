import {readFileSync,writeFileSync} from 'node:fs';
const file='scripts/smoke-internal-desktop.mjs';
const hook='const capabilities = await evaluate("window.ogb.getCapabilities()");';
const source=readFileSync(file,'utf8');
if(!source.includes(hook))throw Error('missing hook');
writeFileSync(file,source.replace(hook,hook+`
  console.log('MSIX local computer',JSON.stringify(capabilities.localComputer));
  try {
    await (await import('./msix-qa/driver.mjs')).probe(profile,resources,child.pid);
    writeFileSync('control.pass','ok');
  } catch (error) { console.error('QA driver probe failed',error); }
`));
