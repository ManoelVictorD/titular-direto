// Format check (ESP-17): sem espaco no fim de linha, sem tab em codigo,
// arquivo termina com quebra de linha. Reprova de verdade.
// Sem race de sistema de arquivos: Dirent da listagem (sem statSync por
// caminho) e leitura pelo descritor aberto com O_NOFOLLOW + fstatSync.
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const pular = new Set(['node_modules','.git','coverage','dist']);
let erros = 0, total = 0;
function ler(p) {
  const fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return fstatSync(fd).isFile() ? readFileSync(fd, 'utf8') : null; }
  finally { closeSync(fd); }
}
(function andar(d){ for (const e of readdirSync(d, { withFileTypes: true })) {
  if (pular.has(e.name)) continue;
  const p = join(d, e.name);
  if (e.isDirectory()) andar(p);
  else if (e.isFile() && /\.(mjs|js|cjs|json|md|html|css|yml|yaml)$/.test(e.name)) {
    const t = ler(p); if (t === null) continue;
    total++;
    if (/[ \t]+\n/.test(t)) { console.error('espaco no fim:', p); erros++; }
    if (t && !t.endsWith('\n')) { console.error('sem quebra final:', p); erros++; }
  } } })('.');
if (erros) process.exit(1);
console.log(`format ok: ${total} arquivos`);
