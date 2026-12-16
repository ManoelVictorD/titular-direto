// mutation-check.mjs — elevação 16/12/2026: mutação dirigida.
// Mutantes nomeados em cópias temporárias de src/; a suíte alvo tem
// que matar cada um. Mutante vivo = teste fraco = exit 1.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const MUTANTES = [
  ["src/atRest.ts",
   "if (value === null || value === '' || !activeKey || isEncrypted(value)) return value;",
   "if (true) return value;",
   "cifra em repouso desligada (dado pessoal em claro)"],
  ["src/config.ts",
   "if (!cfg.DATA_ENCRYPTION_KEY) {",
   "if (false) {",
   "aviso de ausência de chave removido"],
  ["src/tickets.ts",
   "insert.run({ ...row, contato_jid: encryptField(row.contato_jid) });",
   "insert.run(row);",
   "contato_jid gravado em claro"],
  ["src/whatsapp/baileys.ts",
   "return typeof jid === 'string' && jid.endsWith('@s.whatsapp.net');",
   "return typeof jid === 'string';",
   "grupo/broadcast aceito como conversa individual"],
];

let vivos = 0;
for (const [arquivo, original, mutado, descricao] of MUTANTES) {
  const tmp = mkdtempSync(join(tmpdir(), "td-mut-"));
  try {
    cpSync(join(raiz, "src"), join(tmp, "src"), { recursive: true });
    for (const nome of ["vitest.config.ts", "tsconfig.json", "package.json"]) {
      cpSync(join(raiz, nome), join(tmp, nome));
    }
    spawnSync("ln", ["-s", join(raiz, "node_modules"), join(tmp, "node_modules")]);
    const alvo = join(tmp, arquivo);
    const fonte = readFileSync(alvo, "utf8");
    if (!fonte.includes(original)) {
      console.error(`ERRO: trecho do mutante não encontrado: ${original}`);
      process.exit(2);
    }
    writeFileSync(alvo, fonte.replace(original, mutado));
    const proc = spawnSync(
      join(raiz, "node_modules", ".bin", "vitest"),
      ["run", "src/__tests__/elevacao.test.ts", "src/__tests__/audit-fixes-13-12.test.ts"],
      { cwd: tmp, encoding: "utf8", timeout: 300000 },
    );
    const morto = proc.status !== 0;
    console.log(`${morto ? "MORTO" : "VIVO "} — ${descricao}`);
    if (!morto) vivos += 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
if (vivos > 0) {
  console.error(`FALHA: ${vivos} mutante(s) vivo(s).`);
  process.exit(1);
}
console.log(`OK: ${MUTANTES.length}/${MUTANTES.length} mutantes mortos.`);
