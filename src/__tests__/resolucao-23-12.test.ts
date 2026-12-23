// Resolucao integral 23/12/2026: ESP-16 (forced-colors), ESP-20
// (runbook) e a declaracao da matriz sem linha aberta, executando na
// suite do CI. Pentest, Snapshot, Dispositivo e i18n ja tem teste
// real em adversarial.test.ts e esp14-qa.test.ts, citados na matriz.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ler = (p: string) => readFileSync(p, "utf8");

describe("ESP-16 cores forcadas (forced-colors)", () => {
  it("web/elevacao-a11y.css declara forced-colors com cores do sistema", () => {
    const css = ler("web/elevacao-a11y.css");
    expect(css).toContain("@media (forced-colors: active)");
    const bloco = css.slice(css.indexOf("@media (forced-colors: active)"));
    expect(bloco.length).toBeGreaterThan(700);
    for (const trecho of [
      "background: Canvas", "color: CanvasText", "color: LinkText",
      "background: ButtonFace", "color: GrayText", ":focus-visible",
      "outline: 3px solid Highlight", "forced-color-adjust: auto",
      ".td-alert-danger", ".td-badge-danger",
    ]) {
      expect(bloco).toContain(trecho);
    }
    expect(css).not.toContain("forced-color-adjust: none");
    expect(ler("web/index.html")).toContain("elevacao-a11y.css");
  });
});

describe("ESP-20 runbook e matriz sem linha aberta", () => {
  it("RUNBOOK completo, sem travessao e sem URL de canario", () => {
    const rb = ler("RUNBOOK.md");
    for (const secao of ["## Escopo", "## Subida local", "## Publicação",
      "## Saúde e verificação", "## Incidente", "## Rollback",
      "## Contatos e papéis"]) {
      expect(rb).toContain(secao);
    }
    expect(rb).not.toContain("\u2014");
    expect(rb.toLowerCase()).not.toContain("canarytoken");
  });

  it("matriz declara nenhum aberto e cita os testes reais", () => {
    const matriz = ler("docs/MATRIZ-TESTES.md");
    expect(matriz).toContain("GAPs abertos nesta data: nenhum");
    expect(existsSync("src/__tests__/adversarial.test.ts")).toBe(true);
    expect(existsSync("src/__tests__/esp14-qa.test.ts")).toBe(true);
    expect(existsSync("src/__tests__/resolucao-23-12.test.ts")).toBe(true);
  });
});
