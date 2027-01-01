/** Collects licence texts of everything bundled into the site. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const packages = ['react', 'react-dom', 'scheduler', 'leaflet', '@fontsource/overpass'];
const text = packages.map((name) => {
  const dir = `node_modules/${name}`;
  const { version, license } = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'));
  const file = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  if (!file || !existsSync(`${dir}/${file}`)) throw new Error(`No licence file in ${name}`);
  return `${name} ${version} (${license})\n\n${readFileSync(`${dir}/${file}`, 'utf8').trim()}\n`;
});
writeFileSync('public/licenses.txt', `This site includes the following open-source software.\n\n${text.join(`\n${'-'.repeat(72)}\n\n`)}`);
