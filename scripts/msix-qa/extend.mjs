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
const inbox='scripts/smoke-packaged-inbox-identity.mjs';
const check='  assert.equal(await evaluate(inspector, "process.pid"), child.pid, "The main debugger must belong to the fixture application");';
const code=readFileSync(inbox,'utf8');
if(!code.includes(check))throw Error('missing inbox hook');
writeFileSync(inbox,code.replace(check,check+`
  if (!process.getBuiltinModule('fs').existsSync('control.pass')) {
    try {
      await (await import('./msix-qa/driver.mjs')).probe(profile,path.join(path.dirname(executable),'resources'),child.pid);
      writeFileSync('control.pass','ok');
    } catch (error) { console.error('QA second driver probe failed',error); }
  }
`));
