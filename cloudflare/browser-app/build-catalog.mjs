// Only package reviewed text and its attribution, never scripts or local skills.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export function buildCatalog() {
  const root = new URL('../../skills/catalog/', import.meta.url);
  const load = path => readFileSync(new URL(path,root),'utf8').replace(/\r\n/g,'\n');
  const files = [], skills = [];
  for (const {name,category,source,license,instructionsSha256} of JSON.parse(load('index.json'))) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(name) || skills.some(s => s.name===name)) throw Error(name);
    const text = load(name+'/SKILL.md');
    if (createHash('sha256').update(text).digest('hex')!==instructionsSha256) throw Error('Unreviewed skill '+name);
    const meta = parse(text.split(/^---\s*$/m)[1]);
    if (meta.name!==name || !meta.description || license!=='Apache-2.0') throw Error('Invalid metadata '+name);
    const refs={};
    const names = readdirSync(new URL(name+'/',root)).filter(f=>/^(?:SKILL\.md|SOURCE\.md|LICENSE(?:\.\w+)?|NOTICE(?:\.\w+)?)$/.test(f));
    if (!names.includes('SOURCE.md') || !names.some(f=>f.startsWith('LICENSE'))) throw Error('Missing credits '+name);
    for (const f of names.sort()) {
      const content = load(name+'/'+f);
      if (!files.includes(content)) files.push(content);
      refs[f] = files.indexOf(content);
    }
    skills.push({name,category,description:meta.description,source,license,refs});
  }
  return {skills,files};
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const catalog=buildCatalog();
  writeFileSync(new URL('./catalog.generated.json',import.meta.url),JSON.stringify(catalog));
  console.log('Verified and bundled '+catalog.skills.length+' skills');
}
