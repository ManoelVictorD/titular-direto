/**
 * Elevação 16/12/2026 — cifra em repouso, avisos honestos
 * (Baileys não-oficial / sem chave), migração de legado e performance.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decryptField, encryptField, isEncrypted } from '../atRest.js';
import { configWarnings, loadConfig } from '../config.js';
import { openDatabase } from '../db.js';
import { enqueueOutbox, pendingOutbox } from '../outbox.js';
import { createTicket, getTicket } from '../tickets.js';

const CHAVE = randomBytes(32).toString('base64');
const JID = '5511999999999@s.whatsapp.net';

afterEach(() => {
  openDatabase(':memory:').close(); // reseta a chave global entre testes
});

describe('cifra em repouso AES-256-GCM (elevação 16/12)', () => {
  it('ticket/outbox gravados cifrados e lidos em claro', () => {
    const db = openDatabase(':memory:', CHAVE);
    const t = createTicket(db, { tipo: 'acesso', contatoJid: JID });
    const bruto = db.prepare('SELECT contato_jid FROM tickets WHERE id = ?').get(t.id) as {
      contato_jid: string;
    };
    expect(isEncrypted(bruto.contato_jid)).toBe(true);
    expect(bruto.contato_jid).not.toContain('5511999999999');
    expect(getTicket(db, t.id)?.contato_jid).toBe(JID);

    enqueueOutbox(db, JID, 'resposta ao titular', t.id);
    const brutoOut = db.prepare('SELECT to_jid, texto FROM outbox').get() as {
      to_jid: string;
      texto: string;
    };
    expect(isEncrypted(brutoOut.to_jid)).toBe(true);
    expect(isEncrypted(brutoOut.texto)).toBe(true);
    const pendentes = pendingOutbox(db);
    expect(pendentes[0]?.to_jid).toBe(JID);
    expect(pendentes[0]?.texto).toBe('resposta ao titular');
    db.close();
  });

  it('arquivo do banco não contém o JID em claro', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'td-elev-'));
    try {
      const arquivo = path.join(dir, 'banco.db');
      const db = openDatabase(arquivo, CHAVE);
      createTicket(db, { tipo: 'acesso', contatoJid: JID });
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.close();
      const conteudo = readFileSync(arquivo);
      expect(conteudo.includes(Buffer.from('5511999999999'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('legado em claro é migrado na abertura com chave', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'td-elev-'));
    try {
      const arquivo = path.join(dir, 'banco.db');
      const semChave = openDatabase(arquivo);
      const t = createTicket(semChave, { tipo: 'acesso', contatoJid: JID });
      semChave.close();
      const comChave = openDatabase(arquivo, CHAVE);
      const bruto = comChave
        .prepare('SELECT contato_jid FROM tickets WHERE id = ?')
        .get(t.id) as { contato_jid: string };
      expect(isEncrypted(bruto.contato_jid)).toBe(true);
      expect(getTicket(comChave, t.id)?.contato_jid).toBe(JID);
      comChave.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sem chave, leitura de campo cifrado falha fechada; chave errada também', () => {
    const db = openDatabase(':memory:', CHAVE);
    const cifrado = encryptField('segredo');
    expect(decryptField(cifrado)).toBe('segredo');
    openDatabase(':memory:').close();
    expect(() => decryptField(cifrado)).toThrow(/DATA_ENCRYPTION_KEY/);
    openDatabase(':memory:', randomBytes(32).toString('base64')).close();
    expect(() => decryptField(cifrado)).toThrow();
    db.close();
  });

  it('chave inválida é recusada na configuração', () => {
    expect(() =>
      loadConfig({ ADMIN_PASSWORD: 'senha-de-teste-forte-123', DATA_ENCRYPTION_KEY: 'curta' }),
    ).toThrow(/DATA_ENCRYPTION_KEY/);
  });
});

describe('avisos honestos (elevação 16/12)', () => {
  it('sem chave e com Baileys, a subida avisa os dois riscos', () => {
    const cfg = loadConfig({ ADMIN_PASSWORD: 'senha-de-teste-forte-123' });
    const avisos = configWarnings(cfg).join(' ');
    expect(avisos).toMatch(/DATA_ENCRYPTION_KEY/);
    expect(avisos).toMatch(/NÃO OFICIAL/);
  });
  it('com chave e provider mock, esses avisos somem', () => {
    const cfg = loadConfig({
      ADMIN_PASSWORD: 'senha-de-teste-forte-123',
      DATA_ENCRYPTION_KEY: CHAVE,
      WHATSAPP_PROVIDER: 'mock',
    });
    const avisos = configWarnings(cfg).join(' ');
    expect(avisos).not.toMatch(/DATA_ENCRYPTION_KEY/);
    expect(avisos).not.toMatch(/NÃO OFICIAL/);
  });
});

describe('performance (elevação 16/12)', () => {
  it('criação/leitura de tickets cifrados dentro do orçamento', () => {
    const db = openDatabase(':memory:', CHAVE);
    const inicio = performance.now();
    for (let i = 0; i < 500; i++) {
      const t = createTicket(db, { tipo: 'acesso', contatoJid: JID });
      expect(getTicket(db, t.id)?.contato_jid).toBe(JID);
    }
    expect(performance.now() - inicio).toBeLessThan(5000);
    db.close();
  });
});
