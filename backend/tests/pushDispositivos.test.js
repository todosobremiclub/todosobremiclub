// Prueba del envío push directo a dispositivos (sin base ni Firebase reales).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const src = (p) => path.join(__dirname, '..', 'src', p);

// ---- stubs
const queries = [];
let dispositivos = [];
let totalSocios = 3;
const stubDb = {
  query: async (sql, params) => {
    queries.push({ sql, params });
    if (/COUNT\(\*\)::int AS n FROM \(/.test(sql)) return { rows: [{ n: totalSocios }], rowCount: 1 };
    if (/FROM dispositivos_push d/.test(sql)) return { rows: dispositivos, rowCount: dispositivos.length };
    if (/SELECT name FROM clubs/.test(sql)) return { rows: [{ name: 'Flores Juniors' }], rowCount: 1 };
    if (/INSERT INTO notificaciones/.test(sql)) {
      return { rows: [{ id: 'noti-1', club_id: 'club-1', titulo: 'T', cuerpo: 'C', data: params[3], canal: params[4], created_at: new Date() }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  },
};
const enviados = { topic: [], token: [] };
let respuestasToken = [];
const stubAdmin = {
  messaging: () => ({
    send: async (m) => { enviados.topic.push(m); return 'projects/x/messages/123'; },
    sendEach: async (msgs) => {
      msgs.forEach((m) => enviados.token.push(m));
      return { responses: msgs.map((m, i) => respuestasToken[i] || { success: true }) };
    },
  }),
};
require.cache[require.resolve(src('db.js'))] = { id: src('db.js'), filename: src('db.js'), loaded: true, exports: stubDb };
require.cache[require.resolve(src('config/firebaseAdmin.js'))] = { id: 'fb', filename: 'fb', loaded: true, exports: { initFirebase: () => stubAdmin } };
require.cache[require.resolve(src('services/whatsappService.js'))] = { id: 'wa', filename: 'wa', loaded: true, exports: { enviarPlantillaWhatsapp: async () => ({ ok: true }), getCupoRestante: async () => ({ habilitado: false }) } };

const svc = require(src('services/notificacionesService.js'));

function reset() {
  queries.length = 0; enviados.topic.length = 0; enviados.token.length = 0;
  respuestasToken = [];
}

test('modo topics (default): solo grupo, sin tocar dispositivos', async () => {
  reset(); delete process.env.PUSH_MODO;
  const r = await svc.crearYEnviarNotificacion({ clubId: 'club-1', titulo: 'T', cuerpo: 'C', data: { destino_tipo: 'todos' }, canal: 'app' });
  assert.strictEqual(enviados.topic.length, 1);
  assert.strictEqual(enviados.token.length, 0);
  assert.strictEqual(r.pushResumen, null);
  assert.strictEqual(enviados.topic[0].android.priority, 'high');
  assert.strictEqual(enviados.topic[0].android.notification.tag, 'noti-1');
  assert.strictEqual(enviados.topic[0].apns.headers['apns-collapse-id'], 'noti-1');
});

test('modo ambos: grupo + dispositivos, con resumen y baja de inválidos', async () => {
  reset(); process.env.PUSH_MODO = 'ambos';
  dispositivos = [
    { id: 'd1', token: 'tok1', socio_id: 's1' },
    { id: 'd2', token: 'tok2', socio_id: 's1' },
    { id: 'd3', token: 'tok3', socio_id: 's2' },
  ];
  totalSocios = 4;
  respuestasToken = [{ success: true }, { success: false, error: { code: 'messaging/registration-token-not-registered' } }, { success: false, error: { code: 'messaging/internal-error' } }];
  const r = await svc.crearYEnviarNotificacion({ clubId: 'club-1', titulo: 'T', cuerpo: 'C', data: { destino_tipo: 'todos' }, canal: 'app' });
  assert.strictEqual(enviados.topic.length, 1);
  assert.strictEqual(enviados.token.length, 3);
  assert.strictEqual(r.pushResumen.ok, 1);
  assert.strictEqual(r.pushResumen.fallidos, 2);
  assert.strictEqual(r.pushResumen.sociosConDispositivo, 2);
  assert.strictEqual(r.pushResumen.sinDispositivo, 2);
  assert.strictEqual(r.pushResumen.invalidosDadosDeBaja, 1);
  const baja = queries.find((q) => /SET activo = false/.test(q.sql));
  assert.deepStrictEqual(baja.params[0], ['d2']); // solo el inválido, no el error transitorio
  const resumen = queries.find((q) => /SET push_total/.test(q.sql));
  assert.deepStrictEqual(resumen.params.slice(0, 4), [3, 1, 2, 2]);
  assert.strictEqual(enviados.token[0].android.notification.tag, 'noti-1');
  assert.strictEqual(enviados.token[0].token, 'tok1');
});

test('modo tokens: no manda al grupo y guarda el resumen en firebase_message_id', async () => {
  reset(); process.env.PUSH_MODO = 'tokens';
  dispositivos = [{ id: 'd1', token: 'tok1', socio_id: 's1' }];
  totalSocios = 1;
  const r = await svc.crearYEnviarNotificacion({ clubId: 'club-1', titulo: 'T', cuerpo: 'C', data: { destino_tipo: 'todos' }, canal: 'app' });
  assert.strictEqual(enviados.topic.length, 0);
  assert.strictEqual(enviados.token.length, 1);
  assert.strictEqual(r.notificacion.firebase_message_id, 'tokens:1/1');
});

test('modo ambos: si el envío por dispositivos falla, el grupo igual salió y no se corta', async () => {
  reset(); process.env.PUSH_MODO = 'ambos';
  const original = stubDb.query;
  stubDb.query = async (sql, params) => {
    if (/FROM dispositivos_push d/.test(sql)) throw new Error('tabla inexistente');
    return original(sql, params);
  };
  const r = await svc.crearYEnviarNotificacion({ clubId: 'club-1', titulo: 'T', cuerpo: 'C', data: { destino_tipo: 'todos' }, canal: 'app' });
  stubDb.query = original;
  assert.strictEqual(enviados.topic.length, 1);
  assert.strictEqual(r.pushResumen, null);
  assert.ok(r.notificacion.firebase_message_id);
});

test('modo desconocido cae en topics', () => {
  process.env.PUSH_MODO = 'cualquiera';
  assert.strictEqual(svc.pushModo(), 'topics');
  delete process.env.PUSH_MODO;
});
