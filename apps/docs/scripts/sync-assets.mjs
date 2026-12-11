import { copyFile, mkdir } from 'node:fs/promises';

const output = new URL('../public/', import.meta.url);
await mkdir(output, { recursive: true });
await copyFile(new URL('../../../public/startupbot-icon-512.png', import.meta.url), new URL('app-icon.png', output));
