// ═══════════════════════════════════════════════════════════════
// CONTROLE DE PNEUS
// Dados em appdata/pneus, separado de appdata/main: versões antigas do app
// regravam appdata/main inteiro e apagariam o controle se ele ficasse lá.
// Depende de: db, currentUser, abastecimentos, idCaminhao, showToast, showPage.
// ═══════════════════════════════════════════════════════════════
(function () {
'use strict';

// ── Configuração dos conjuntos ─────────────────────────────────
// Eixo: [número, 'S' rodado simples | 'D' rodado duplo, rótulo]
const CONJUNTOS = {
  lors01: {
    nome: 'LORS-01', resumo: 'Actros 6x4 + bitrem 3+3 eixos · 9 eixos',
    unidades: [
      { nome: 'Cavalo Actros 6x4', eixos: [[1,'S','Direção'], [2,'D','Tração'], [3,'D','Tração']] },
      { nome: '1ª carreta do bitrem', eixos: [[4,'D'], [5,'D'], [6,'D']] },
      { nome: '2ª carreta do bitrem', eixos: [[7,'D'], [8,'D'], [9,'D']] },
    ],
  },
  lors11: {
    nome: 'LORS-11', resumo: 'AROCS 6x4 + julieta de 4 eixos · 7 eixos',
    unidades: [
      { nome: 'Caminhão AROCS 6x4', eixos: [[1,'S','Direção'], [2,'D','Tração'], [3,'D','Tração']] },
      { nome: 'Julieta', eixos: [[4,'D','Dianteiro'], [5,'D','Dianteiro'], [6,'D','Traseiro'], [7,'D','Traseiro']] },
    ],
  },
};
const ESTEPES = ['EST1', 'EST2'];
const ESTAGIOS = ['Novo', '1º recape', '2º recape', '3º recape'];
const SIGLAS = ['N', 'R1', 'R2', 'R3'];
const TIPOS = { montagem:'Montagem', rodizio:'Rodízio', reparo:'Reparo', recape:'Recape', retirada:'Retirada', descarte:'Descarte' };

const posicoesDoEixo = (n, tipo) => tipo === 'S' ? [n+'E', n+'D'] : [n+'EE', n+'EI', n+'DI', n+'DE'];
const posicoes = cam => CONJUNTOS[cam].unidades
  .flatMap(u => u.eixos.flatMap(([n, t]) => posicoesDoEixo(n, t))).concat(ESTEPES);
const ehEstepe = pos => !!pos && pos.startsWith('EST');
function nomePosicao(pos) {
  if (!pos) return '—';
  if (ehEstepe(pos)) return 'Estepe ' + pos.slice(3);
  const [, n, lado, fila] = pos.match(/^(\d+)([ED])([EI])?$/);
  return `Eixo ${n} ${lado === 'E' ? 'esquerdo' : 'direito'}${fila ? (fila === 'E' ? ' externo' : ' interno') : ''}`;
}

// ── Regras (funções puras sobre os dados) ──────────────────────
const vazio = () => ({ pneus: [], eventos: [] });
const normaliza = d => ({ pneus: (d && d.pneus) || [], eventos: (d && d.eventos) || [] });
const novoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// Reaplica os lançamentos, na ordem em que foram feitos, e devolve a situação de cada pneu
function estados(dados) {
  const mapa = new Map(dados.pneus.map(p => [p.id, {
    p, local: 'estoque', cam: null, pos: null, kmIni: null, estagio: p.estagio || 0,
    kmTotal: 0, kmVida: 0, reparos: 0, custo: p.valor || 0, ultima: '',
  }]));
  dados.eventos.forEach(e => {
    const s = mapa.get(e.pneuId);
    if (!s) return;
    const fechaTrecho = () => {
      if (s.local !== 'montado' || ehEstepe(s.pos) || e.km == null) return;
      const k = Math.max(0, e.km - s.kmIni);
      s.kmTotal += k; s.kmVida += k;
    };
    const sai = local => { s.local = local; s.cam = null; s.pos = null; s.kmIni = null; };
    if (e.tipo === 'montagem') { fechaTrecho(); s.local = 'montado'; s.cam = e.cam; s.pos = e.pos; s.kmIni = e.km; }
    if (e.tipo === 'rodizio')  { fechaTrecho(); s.pos = e.pos; s.kmIni = e.km; }
    if (e.tipo === 'reparo')   { s.reparos++; s.custo += e.custo || 0; }
    if (e.tipo === 'recape') {
      fechaTrecho(); s.estagio = e.n; s.kmVida = 0; s.custo += e.custo || 0;
      if (e.mantem && s.local === 'montado') s.kmIni = e.km; else sai('estoque');
    }
    if (e.tipo === 'retirada') { fechaTrecho(); sai('estoque'); }
    if (e.tipo === 'descarte') { fechaTrecho(); sai('descartado'); }
    s.ultima = e.data;
  });
  return mapa;
}
const ocupante = (mapa, cam, pos) => [...mapa.values()].find(s => s.local === 'montado' && s.cam === cam && s.pos === pos);
// Km do trecho ainda aberto (pneu rodando)
const kmAberto = (s, kmCam) => (s.local === 'montado' && !ehEstepe(s.pos) && kmCam != null) ? Math.max(0, kmCam - s.kmIni) : 0;

function temConflito(dados) {
  const vistos = new Set();
  return [...estados(dados).values()].some(s => {
    if (s.local !== 'montado') return false;
    const k = s.cam + '|' + s.pos;
    if (vistos.has(k)) return true;
    vistos.add(k); return false;
  });
}

// Aplica uma operação sobre `dados`. Devolve a mensagem de erro, ou null se deu certo.
function aplicar(dados, op, autor) {
  const mapa = estados(dados);
  const grupo = novoId();
  const evento = (pneuId, tipo, extra) => dados.eventos.push(Object.assign({
    id: novoId(), grupo, pneuId, tipo, data: op.data, km: op.km, cam: null, pos: null,
    custo: null, n: null, mantem: false, obs: op.obs || '', por: autor || '',
  }, extra));

  function criarPneu(n, g) {
    const fogo = String(n.fogo || '').trim().toUpperCase();
    if (!fogo) return { erro: 'Informe o número de fogo do pneu.' };
    if (dados.pneus.some(p => p.fogo === fogo)) return { erro: `Já existe um pneu com o número ${fogo}.` };
    const pneu = { id: novoId(), grupo: g, fogo, marca: n.marca || '', medida: n.medida || '',
                   valor: n.valor || 0, estagio: n.estagio || 0 };
    dados.pneus.push(pneu);
    return { id: pneu.id };
  }
  const exigeData = s => {
    if (!op.data) return 'Informe a data.';
    if (s && s.ultima && op.data < s.ultima) return `O pneu ${s.p.fogo} tem lançamento em ${dataBR(s.ultima)}. A data não pode ser anterior.`;
    return null;
  };
  const exigeKm = s => {
    if (op.km == null || !(op.km >= 0)) return 'Informe o km do caminhão.';
    if (s && s.local === 'montado' && op.km < s.kmIni) return `Km menor que o da última movimentação do pneu ${s.p.fogo} (${numero(s.kmIni)} km).`;
    return null;
  };
  // Pneu que vai entrar numa posição: do estoque (id) ou novo (dados de cadastro)
  function pneuQueEntra(entra) {
    if (entra.novo) return criarPneu(entra.novo, grupo);
    const s = mapa.get(entra.pneuId);
    if (!s || s.local !== 'estoque') return { erro: 'Escolha um pneu do estoque.' };
    const erro = exigeData(s);
    return erro ? { erro } : { id: entra.pneuId };
  }

  if (op.acao === 'lote') {
    const itens = op.itens.filter(i => String(i.fogo || '').trim());
    if (!itens.length) return 'Preencha o número de fogo de pelo menos uma posição.';
    for (const i of itens) {
      const erro = exigeData() || exigeKm();
      if (erro) return erro;
      if (ocupante(mapa, op.cam, i.pos)) return `${nomePosicao(i.pos)} já está ocupada.`;
      const g = novoId();
      const r = criarPneu(Object.assign({}, op.base, { fogo: i.fogo }), g);
      if (r.erro) return r.erro;
      evento(r.id, 'montagem', { grupo: g, cam: op.cam, pos: i.pos });
    }
    return null;
  }

  if (op.acao === 'montar') {
    const erro = exigeData() || exigeKm();
    if (erro) return erro;
    if (!posicoes(op.cam).includes(op.pos)) return 'Posição inválida.';
    if (ocupante(mapa, op.cam, op.pos)) return `${nomePosicao(op.pos)} já está ocupada.`;
    const r = pneuQueEntra(op.entra);
    if (r.erro) return r.erro;
    evento(r.id, 'montagem', { cam: op.cam, pos: op.pos });
    return null;
  }

  const s = mapa.get(op.pneuId);
  if (!s) return 'Pneu não encontrado. Recarregue a tela.';

  if (op.acao === 'desfazer') {
    const ultimo = [...dados.eventos].reverse().find(e => e.pneuId === op.pneuId);
    if (!ultimo) return 'Não há lançamento para desfazer.';
    const doGrupo = dados.eventos.filter(e => e.grupo === ultimo.grupo);
    for (const e of doGrupo) {
      const depois = dados.eventos.slice(dados.eventos.indexOf(e) + 1)
        .some(x => x.pneuId === e.pneuId && x.grupo !== ultimo.grupo);
      if (depois) return 'O outro pneu dessa movimentação tem lançamentos posteriores. Desfaça esses primeiro.';
    }
    dados.eventos = dados.eventos.filter(e => e.grupo !== ultimo.grupo);
    dados.pneus = dados.pneus.filter(p => p.grupo !== ultimo.grupo || dados.eventos.some(e => e.pneuId === p.id));
    return temConflito(dados) ? 'Não é possível desfazer: a posição antiga já está ocupada por outro pneu.' : null;
  }

  if (s.local === 'descartado') return 'Pneu já descartado.';
  const montado = s.local === 'montado';
  const onde = { cam: s.cam, pos: s.pos };
  let erro = exigeData(s) || (montado ? exigeKm(s) : null);
  if (erro) return erro;

  if (op.acao === 'rodizio') {
    if (!montado) return 'O pneu não está montado.';
    if (!posicoes(s.cam).includes(op.pos) || op.pos === s.pos) return 'Escolha a nova posição.';
    const outro = ocupante(mapa, s.cam, op.pos);
    if (outro) {
      erro = exigeData(outro) || exigeKm(outro);
      if (erro) return erro;
    }
    evento(s.p.id, 'rodizio', { cam: s.cam, pos: op.pos });
    if (outro) evento(outro.p.id, 'rodizio', { cam: s.cam, pos: s.pos });
    return null;
  }
  if (op.acao === 'trocar') {
    if (!montado) return 'O pneu não está montado.';
    const r = pneuQueEntra(op.entra);
    if (r.erro) return r.erro;
    evento(s.p.id, op.destino === 'descarte' ? 'descarte' : 'retirada', onde);
    evento(r.id, 'montagem', onde);
    return null;
  }
  if (op.acao === 'reparo') { evento(s.p.id, 'reparo', Object.assign({ custo: op.custo || 0 }, onde)); return null; }
  if (op.acao === 'recape') {
    if (s.estagio >= 3) return 'Este pneu já está no 3º recape.';
    evento(s.p.id, 'recape', Object.assign({ custo: op.custo || 0, n: s.estagio + 1, mantem: montado && !!op.mantem }, onde));
    return null;
  }
  if (op.acao === 'retirar') {
    if (!montado) return 'O pneu não está montado.';
    evento(s.p.id, 'retirada', onde); return null;
  }
  if (op.acao === 'descartar') { evento(s.p.id, 'descarte', onde); return null; }
  return 'Operação desconhecida.';
}

// ── Formatação ─────────────────────────────────────────────────
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const numero = v => v == null ? '—' : Math.round(v).toLocaleString('pt-BR');
const dinheiro = v => 'R$ ' + (v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function dataBR(d) { return d ? d.split('-').reverse().join('/') : '—'; }
const hoje = () => new Date().toLocaleDateString('en-CA'); // AAAA-MM-DD no fuso local

// ── Persistência ───────────────────────────────────────────────
const CACHE_KEY = 'lors_pneus_v1';
let dados = null;          // null = ainda não carregado
let daNuvem = false;
let aviso = '';
let atual = 'lors01';

const ref = () => db.collection('appdata').doc('pneus');
const guardaCache = () => localStorage.setItem(CACHE_KEY, JSON.stringify(dados));

async function carregar() {
  try {
    const snap = await ref().get();
    dados = snap.exists ? normaliza(snap.data()) : vazio();
    daNuvem = true; aviso = ''; guardaCache();
  } catch (e) {
    console.warn('Pneus: não foi possível ler o Firestore.', e);
    try { dados = normaliza(JSON.parse(localStorage.getItem(CACHE_KEY))); } catch (_) { dados = vazio(); }
    daNuvem = false;
    aviso = e.code === 'permission-denied'
      ? 'O Firebase não liberou a leitura do controle de pneus (regras de acesso). Avise o administrador.'
      : 'Sem conexão: mostrando a última cópia deste aparelho. Lançamentos só são gravados com internet.';
  }
}

// Grava dentro de uma transação: lê o que está na nuvem, aplica e devolve.
// Assim dois aparelhos não sobrescrevem o lançamento um do outro.
async function gravar(fn) {
  let resultado, erro;
  try {
    await db.runTransaction(async t => {
      const snap = await t.get(ref());
      const d = snap.exists ? normaliza(snap.data()) : vazio();
      erro = fn(d);
      if (erro) return;
      t.set(ref(), { pneus: d.pneus, eventos: d.eventos, updatedAt: new Date().toISOString(), updatedBy: currentUser.email });
      resultado = d;
    });
  } catch (e) {
    console.warn('Pneus: falha ao gravar.', e);
    return e.code === 'permission-denied'
      ? 'NÃO SALVO: o Firebase negou a gravação (regras de acesso). Avise o administrador.'
      : 'NÃO SALVO: sem conexão com o banco. Tente de novo.';
  }
  if (erro) return erro;
  dados = resultado; daNuvem = true; aviso = ''; guardaCache();
  return null;
}

const podeEditar = () => !!currentUser && currentUser.role !== 'viewer';

// Maior km conhecido do caminhão: abastecimentos ou lançamentos de pneu
function kmDoCaminhao(cam) {
  const id = idCaminhao(cam);
  const kms = abastecimentos.filter(a => (a.caminhao === id || a.caminhao === cam) && a.km != null).map(a => a.km)
    .concat((dados ? dados.eventos : []).filter(e => e.cam === cam && e.km != null).map(e => e.km));
  return kms.length ? Math.max(...kms) : null;
}

// ── Tela ───────────────────────────────────────────────────────
const CSS = `
.pn-barra{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:14px}
.pn-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin-bottom:16px}
.pn-unidades{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start}
.pn-unidade{background:#fff;border:1px solid var(--border);border-radius:10px;padding:12px 10px}
.pn-unidade h4{font-family:var(--font-head);font-size:12px;text-align:center;margin-bottom:10px}
.pn-frente{font-size:9px;color:var(--muted);text-align:center;letter-spacing:.1em;margin-bottom:6px}
.pn-eixo{position:relative;display:flex;justify-content:center;align-items:center;gap:3px;margin-bottom:18px}
.pn-eixo:before{content:'';position:absolute;left:14px;right:14px;top:50%;height:5px;background:#c9c4b8;border-radius:3px}
.pn-eixo span.rot{position:absolute;left:0;right:0;bottom:-14px;text-align:center;font-size:9px;color:var(--muted)}
.pn-meio{width:40px;display:flex;justify-content:center;z-index:1}
.pn-meio b{font-size:10px;background:#fff;border:1px solid var(--border);border-radius:10px;padding:1px 6px}
.pn-pneu{position:relative;z-index:1;width:50px;height:74px;border-radius:9px;border:2px solid rgba(0,0,0,.35);color:#fff;cursor:pointer;
  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font-family:var(--font-mono);padding:2px;line-height:1.1}
.pn-pneu:hover{outline:3px solid var(--ink)}
.pn-pneu small{font-size:8px}.pn-pneu b{font-size:10px;max-width:44px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pn-pneu em{font-style:normal;font-size:9px;font-weight:700;background:rgba(0,0,0,.28);border-radius:6px;padding:0 4px}
.pn-pneu i{position:absolute;top:-7px;right:-5px;font-style:normal;font-size:9px;background:#fff;color:var(--ink);border:1px solid var(--ink);border-radius:9px;padding:0 4px}
.pn-vazio{background:#fff;border:2px dashed #b9b4a8;color:var(--muted)}
.pn-fantasma{width:50px;z-index:0}
.pn-e0{background:#1a6b45}.pn-e1{background:#2d4a8a}.pn-e2{background:#e8a020;color:#0f0e11}.pn-e3{background:#b72b2b}
.pn-estepes{display:flex;gap:8px;justify-content:center;align-items:center}
.pn-legenda{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--muted);margin:12px 0 22px}
.pn-legenda span{display:inline-flex;align-items:center;gap:5px}
.pn-legenda u{width:12px;height:16px;border-radius:3px;display:inline-block}
.pn-titulo{font-family:var(--font-head);font-size:14px;font-weight:700;margin:20px 0 8px}
.pn-aviso{background:var(--yellow-lt);border:1px solid var(--yellow);border-radius:var(--r);padding:10px 14px;font-size:12px;margin-bottom:14px}
.pn-modal{max-height:92vh;overflow:auto}.pn-modal.larga{width:620px}
.pn-info{background:var(--paper2);border-radius:var(--r);padding:12px 14px;font-size:12px;line-height:1.8;margin-bottom:14px}
.pn-acoes{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}
.pn-erro{color:var(--red);font-size:12px;margin-top:12px}
.pn-lote{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:6px 14px;margin-top:14px}
.pn-lote div{display:flex;align-items:center;gap:8px;font-size:11px}.pn-lote div span{flex:1}.pn-lote input{width:100px;padding:5px 8px;font-size:12px}
.so-celular{display:none}
@media (max-width:900px){.so-celular{display:inline-flex}.pn-unidade{margin:0 auto}}
`;

const $ = id => document.getElementById(id);

function pneuHTML(cam, pos, mapa, kmCam) {
  const s = ocupante(mapa, cam, pos);
  const rotulo = ehEstepe(pos) ? 'E' + pos.slice(3) : pos;
  if (!s) return `<button type="button" class="pn-pneu pn-vazio" data-pos="${pos}" title="${nomePosicao(pos)} — vazio"><small>${rotulo}</small><b>+</b></button>`;
  const km = s.kmVida + kmAberto(s, kmCam);
  return `<button type="button" class="pn-pneu pn-e${s.estagio}" data-pneu="${s.p.id}" title="${esc(nomePosicao(pos))} · ${esc(s.p.fogo)} · ${ESTAGIOS[s.estagio]} · ${numero(km)} km">
    <small>${rotulo}</small><b>${esc(s.p.fogo)}</b><em>${SIGLAS[s.estagio]}</em><small>${km >= 1000 ? (km / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + 'k' : numero(km)} km</small>
    ${s.reparos ? `<i title="${s.reparos} reparo(s)">🔧${s.reparos}</i>` : ''}</button>`;
}

function eixoHTML(cam, [n, tipo, rotulo], mapa, kmCam) {
  const p = pos => pneuHTML(cam, pos, mapa, kmCam);
  const [a, b, c, d] = posicoesDoEixo(n, tipo);
  const fantasma = '<div class="pn-fantasma"></div>';
  const meio = `<div class="pn-meio"><b>${n}</b></div>`;
  const miolo = tipo === 'S' ? p(a) + fantasma + meio + fantasma + p(b) : p(a) + p(b) + meio + p(c) + p(d);
  return `<div class="pn-eixo">${miolo}${rotulo ? `<span class="rot">${rotulo}</span>` : ''}</div>`;
}

function render() {
  const el = $('pagePneus');
  if (!el) return;
  if (!dados) { el.innerHTML = '<div style="padding:40px;text-align:center;color:var(--muted)">Carregando pneus…</div>'; return; }

  const conj = CONJUNTOS[atual];
  const mapa = estados(dados);
  const todos = [...mapa.values()];
  const kmCam = kmDoCaminhao(atual);
  const noCaminhao = todos.filter(s => s.local === 'montado' && s.cam === atual);
  const estoque = todos.filter(s => s.local === 'estoque');
  const rodando = noCaminhao.filter(s => !ehEstepe(s.pos)).length;
  const totalRodagem = posicoes(atual).length - ESTEPES.length;

  const cards = [
    ['Km do caminhão', kmCam == null ? '—' : numero(kmCam)],
    ['Posições montadas', `${rodando} / ${totalRodagem}`],
    ['Recapados montados', noCaminhao.filter(s => s.estagio > 0).length],
    ['Em estoque (geral)', estoque.length],
    ['Descartados (geral)', todos.filter(s => s.local === 'descartado').length],
    ['Gasto nos pneus montados', dinheiro(noCaminhao.reduce((t, s) => t + s.custo, 0))],
  ].map(([l, v]) => `<div class="card"><div class="card-label">${l}</div><div class="card-value neu" style="font-size:18px">${v}</div></div>`).join('');

  const eventos = dados.eventos.filter(e => e.cam === atual || !e.cam).slice(-150).reverse();
  const fogoDe = id => (dados.pneus.find(p => p.id === id) || {}).fogo || '—';

  el.innerHTML = `
    ${aviso ? `<div class="pn-aviso">⚠ ${esc(aviso)}</div>` : ''}
    <div class="pn-barra">
      <button type="button" class="btn btn-sm so-celular" data-ir="lancamentos">← Lançamentos</button>
      ${Object.entries(CONJUNTOS).map(([k, c]) => `<button type="button" class="btn ${k === atual ? 'btn-primary' : ''}" data-cam="${k}">🚛 ${c.nome}</button>`).join('')}
      <span style="font-size:11px;color:var(--muted)">${conj.resumo}</span>
      <div style="flex:1"></div>
      ${podeEditar() ? '<button type="button" class="btn btn-success btn-sm" data-lote="1">+ Montar vários</button>' : ''}
    </div>
    <div class="pn-cards">${cards}</div>
    <div class="pn-unidades">
      ${conj.unidades.map((u, i) => `<div class="pn-unidade">
        <h4>${u.nome}</h4>${i === 0 ? '<div class="pn-frente">▲ FRENTE · esquerdo | direito</div>' : ''}
        ${u.eixos.map(e => eixoHTML(atual, e, mapa, kmCam)).join('')}</div>`).join('')}
      <div class="pn-unidade"><h4>Estepes</h4><div class="pn-estepes">${ESTEPES.map(p => pneuHTML(atual, p, mapa, kmCam)).join('')}</div></div>
    </div>
    <div class="pn-legenda">
      ${ESTAGIOS.map((n, i) => `<span><u class="pn-e${i}"></u>${SIGLAS[i]} = ${n}</span>`).join('')}
      <span>🔧 reparos</span><span>Toque em um pneu para lançar rodízio, troca, reparo ou recape.</span>
    </div>

    <div class="pn-titulo">Estoque e fora do caminhão (${estoque.length})</div>
    <div class="table-wrap"><table>
      <thead><tr><th>Nº de fogo</th><th>Marca / medida</th><th>Situação</th><th class="r">Km rodado</th><th class="r">Gasto</th></tr></thead>
      <tbody>${estoque.length ? estoque.map(s => `<tr data-pneu="${s.p.id}" style="cursor:pointer">
        <td><strong>${esc(s.p.fogo)}</strong></td><td>${esc([s.p.marca, s.p.medida].filter(Boolean).join(' · ') || '—')}</td>
        <td>${ESTAGIOS[s.estagio]}</td><td class="r">${numero(s.kmTotal)}</td><td class="r">${dinheiro(s.custo)}</td></tr>`).join('')
        : '<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:18px">Nenhum pneu em estoque.</td></tr>'}</tbody>
    </table></div>

    <div class="pn-titulo">Histórico de ${conj.nome}</div>
    <div class="table-wrap"><table>
      <thead><tr><th>Data</th><th>Pneu</th><th>Apontamento</th><th>Posição</th><th class="r">Km</th><th class="r">Custo</th><th>Observação</th></tr></thead>
      <tbody>${eventos.length ? eventos.map(e => `<tr data-pneu="${e.pneuId}" style="cursor:pointer">
        <td>${dataBR(e.data)}</td><td><strong>${esc(fogoDe(e.pneuId))}</strong></td>
        <td>${e.tipo === 'recape' ? ESTAGIOS[e.n] : TIPOS[e.tipo]}</td><td>${e.pos ? nomePosicao(e.pos) : 'Estoque'}</td>
        <td class="r">${numero(e.km)}</td><td class="r">${e.custo ? dinheiro(e.custo) : '—'}</td><td>${esc(e.obs)}</td></tr>`).join('')
        : '<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:18px">Nenhum apontamento ainda.</td></tr>'}</tbody>
    </table></div>`;
}

// ── Janelas ────────────────────────────────────────────────────
let ctx = null; // o que a janela aberta está fazendo

function janela(titulo, corpo, larga) {
  $('pnTitulo').textContent = titulo;
  $('pnCorpo').innerHTML = corpo;
  $('pnJanela').classList.toggle('larga', !!larga);
  $('pnFundo').classList.add('open');
}
const fechar = () => { $('pnFundo').classList.remove('open'); ctx = null; };

const campo = (rotulo, html, cheio) => `<div class="form-group${cheio ? ' full' : ''}"><label>${rotulo}</label>${html}</div>`;
const opcoes = lista => lista.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('');
const camposDataKm = (km, kmObrigatorio) =>
  campo('Data', `<input name="data" type="date" value="${hoje()}" required>`) +
  (kmObrigatorio ? campo('Km do caminhão', `<input name="km" type="number" step="any" min="0" value="${km == null ? '' : km}" required>`) : '');
const camposPneuNovo = comFogo =>
  (comFogo ? campo('Nº de fogo', '<input name="fogo" autocomplete="off">') : '') +
  campo('Situação do pneu', `<select name="estagio">${opcoes(ESTAGIOS.map((n, i) => [i, n]))}</select>`) +
  campo('Marca / modelo', '<input name="marca">') +
  campo('Medida', '<input name="medida" placeholder="Ex: 295/80 R22.5">') +
  campo('Valor por pneu (R$)', '<input name="valor" type="number" step="0.01" min="0">');

// Bloco "qual pneu entra": do estoque ou um novo
function camposEntra() {
  const estoque = [...estados(dados).values()].filter(s => s.local === 'estoque');
  const lista = [['', '➕ Cadastrar pneu']].concat(estoque.map(s => [s.p.id, `${s.p.fogo} — ${ESTAGIOS[s.estagio]} ${s.p.marca}`]));
  return campo('Pneu que entra', `<select name="entra">${opcoes(lista)}</select>`, true) +
    `<div class="form-grid full" id="pnNovo" style="grid-column:1/-1">${camposPneuNovo(true)}</div>`;
}

const formulario = (campos, botao, extra) => `<form id="pnForm"><div class="form-grid">${campos}</div>${extra || ''}
  <div class="pn-erro" id="pnErro"></div>
  <div class="form-actions"><button type="button" class="btn" data-fechar="1">Cancelar</button>
  <button type="submit" class="btn btn-success">${botao}</button></div></form>`;

function abrirPosicao(pos) {
  if (!podeEditar()) return showToast('Seu usuário é somente leitura.', 'error');
  ctx = { acao: 'montar', cam: atual, pos };
  janela(`${CONJUNTOS[atual].nome} · ${nomePosicao(pos)}`,
    formulario(camposDataKm(kmDoCaminhao(atual), true) + camposEntra() + campo('Observação', '<input name="obs">', true), 'Montar pneu'));
}

function abrirLote() {
  const mapa = estados(dados);
  const vazias = posicoes(atual).filter(p => !ocupante(mapa, atual, p));
  if (!vazias.length) return showToast('Não há posição vazia neste caminhão.', 'error');
  ctx = { acao: 'lote', cam: atual };
  janela(`Montar vários — ${CONJUNTOS[atual].nome}`, formulario(
    camposDataKm(kmDoCaminhao(atual), true) + camposPneuNovo(false), 'Montar pneus',
    `<div style="font-size:11px;color:var(--muted);margin-top:14px">Digite o número de fogo nas posições que receberão pneu. As em branco são ignoradas.</div>
     <div class="pn-lote">${vazias.map(p => `<div><span>${nomePosicao(p)}</span><input data-lotepos="${p}" placeholder="Nº de fogo" autocomplete="off"></div>`).join('')}</div>`), true);
}

function resumoPneu(s) {
  const kmCam = s.cam ? kmDoCaminhao(s.cam) : null;
  const aberto = kmAberto(s, kmCam);
  const total = s.kmTotal + aberto;
  const onde = s.local === 'montado' ? `${CONJUNTOS[s.cam].nome} · ${nomePosicao(s.pos)}` : s.local === 'estoque' ? 'Estoque' : 'Descartado';
  return `<div class="pn-info">
    <strong>${onde}</strong> · ${ESTAGIOS[s.estagio]}<br>
    ${esc([s.p.marca, s.p.medida].filter(Boolean).join(' · ') || 'Marca não informada')}<br>
    Km desde ${s.estagio ? 'o último recape' : 'novo/cadastro'}: <strong>${numero(s.kmVida + aberto)}</strong> · Km total: <strong>${numero(total)}</strong><br>
    Gasto: <strong>${dinheiro(s.custo)}</strong>${total > 0 && s.custo ? ` · ${(s.custo / total).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 3 })} por km` : ''} · Reparos: <strong>${s.reparos}</strong>
  </div>`;
}

function abrirPneu(id) {
  const s = estados(dados).get(id);
  if (!s) return;
  const botoes = [];
  if (s.local === 'montado') botoes.push(['rodizio', '🔄 Rodízio'], ['trocar', '⇄ Trocar pneu'], ['retirar', '⬇ Retirar p/ estoque']);
  if (s.local === 'estoque') botoes.push(['montar', '⬆ Montar']);
  if (s.local !== 'descartado') {
    botoes.push(['reparo', '🔧 Reparo']);
    if (s.estagio < 3) botoes.push(['recape', `♻ ${ESTAGIOS[s.estagio + 1]}`]);
    botoes.push(['descartar', '✕ Descartar']);
  }
  const hist = dados.eventos.filter(e => e.pneuId === id).reverse();
  ctx = { pneuId: id };
  janela(`Pneu ${s.p.fogo}`, resumoPneu(s) +
    (podeEditar() ? `<div class="pn-acoes">${botoes.map(([a, t]) => `<button type="button" class="btn btn-sm" data-acao="${a}">${t}</button>`).join('')}</div>` : '') +
    '<div id="pnArea"></div>' +
    `<div class="pn-titulo" style="margin-top:6px">Histórico do pneu</div>
     <div style="font-size:11px;line-height:1.9">${hist.map(e => `${dataBR(e.data)} · <strong>${e.tipo === 'recape' ? ESTAGIOS[e.n] : TIPOS[e.tipo]}</strong> · ${e.pos ? nomePosicao(e.pos) : 'estoque'}${e.km != null ? ' · ' + numero(e.km) + ' km' : ''}${e.custo ? ' · ' + dinheiro(e.custo) : ''}${e.obs ? ' · ' + esc(e.obs) : ''}`).join('<br>')}</div>
     ${podeEditar() && hist.length ? '<div style="margin-top:10px"><button type="button" class="btn btn-danger btn-sm" data-desfazer="1">↶ Desfazer último apontamento</button></div>' : ''}
     <div class="pn-erro" id="pnErroGeral"></div>`);
}

function escolherAcao(acao) {
  const s = estados(dados).get(ctx.pneuId);
  const montado = s.local === 'montado';
  const km = montado ? kmDoCaminhao(s.cam) : null;
  const obs = campo('Observação', '<input name="obs">', true);
  let campos = camposDataKm(km, montado), botao = 'Salvar';
  ctx.acao = acao;

  if (acao === 'montar') {
    const mapa = estados(dados);
    const livres = Object.keys(CONJUNTOS).flatMap(c => posicoes(c).filter(p => !ocupante(mapa, c, p))
      .map(p => [c + '|' + p, `${CONJUNTOS[c].nome} · ${nomePosicao(p)}`]));
    campos = campo('Posição', `<select name="destino">${opcoes(livres)}</select>`, true) + camposDataKm(kmDoCaminhao(livres[0] ? livres[0][0].split('|')[0] : atual), true);
    botao = 'Montar';
  }
  if (acao === 'rodizio') {
    const mapa = estados(dados);
    const destinos = posicoes(s.cam).filter(p => p !== s.pos).map(p => {
      const o = ocupante(mapa, s.cam, p);
      return [p, `${nomePosicao(p)} — ${o ? 'troca com ' + o.p.fogo : 'vazio'}`];
    });
    campos = campo('Vai para', `<select name="pos">${opcoes(destinos)}</select>`, true) + campos;
    botao = 'Fazer rodízio';
  }
  if (acao === 'trocar') {
    campos += campo('O pneu que sai vai para', `<select name="destino">${opcoes([['estoque','Estoque'], ['descarte','Descarte']])}</select>`, true) + camposEntra();
    botao = 'Trocar';
  }
  if (acao === 'reparo') { campos += campo('Custo (R$)', '<input name="custo" type="number" step="0.01" min="0">'); botao = 'Registrar reparo'; }
  if (acao === 'recape') {
    campos += campo('Custo do recape (R$)', '<input name="custo" type="number" step="0.01" min="0">');
    if (montado) campos += campo('Depois do recape', `<select name="mantem">${opcoes([['', 'Fica no estoque (monto depois)'], ['1', 'Já voltou para a mesma posição']])}</select>`, true);
    botao = 'Registrar ' + ESTAGIOS[s.estagio + 1];
  }
  if (acao === 'retirar') botao = 'Retirar';
  if (acao === 'descartar') botao = 'Descartar pneu';
  $('pnArea').innerHTML = formulario(campos + obs, botao);
}

const num = v => v === '' || v == null ? null : Number(v);

async function salvarFormulario(form) {
  $('pnErro').textContent = '';
  const f = Object.fromEntries(new FormData(form));
  const novo = () => ({ fogo: f.fogo, marca: f.marca, medida: f.medida, valor: num(f.valor) || 0, estagio: Number(f.estagio) || 0 });
  const op = Object.assign({}, ctx, { data: f.data, km: num(f.km), obs: (f.obs || '').trim(), custo: num(f.custo) });
  if ('entra' in f) op.entra = f.entra ? { pneuId: f.entra } : { novo: novo() };
  if (op.acao === 'montar' && ctx.pneuId) {
    [op.cam, op.pos] = f.destino.split('|');
    op.entra = { pneuId: ctx.pneuId };
  }
  if (op.acao === 'trocar') op.destino = f.destino;
  if (op.acao === 'rodizio') op.pos = f.pos;
  if (op.acao === 'recape') op.mantem = f.mantem === '1';
  if (op.acao === 'lote') {
    op.base = novo();
    op.itens = [...form.querySelectorAll('[data-lotepos]')].map(i => ({ pos: i.dataset.lotepos, fogo: i.value }));
  }
  const botao = form.querySelector('[type=submit]');
  botao.disabled = true;
  const erro = await gravar(d => aplicar(d, op, currentUser.email));
  botao.disabled = false;
  if (erro) { $('pnErro').textContent = erro; return; }
  fechar(); render(); showToast('Apontamento salvo!', 'success');
}

async function desfazer() {
  if (!confirm('Desfazer o último apontamento deste pneu?')) return;
  const id = ctx.pneuId;
  const erro = await gravar(d => aplicar(d, { acao: 'desfazer', pneuId: id }, currentUser.email));
  if (erro) { $('pnErroGeral').textContent = erro; return; }
  fechar(); render(); showToast('Apontamento desfeito.', 'success');
}

// ── Inicialização ──────────────────────────────────────────────
function montarEstrutura() {
  const estilo = document.createElement('style');
  estilo.textContent = CSS;
  document.head.appendChild(estilo);

  const fundo = document.createElement('div');
  fundo.className = 'modal-overlay';
  fundo.id = 'pnFundo';
  fundo.innerHTML = `<div class="modal pn-modal" id="pnJanela"><div class="modal-title"><span id="pnTitulo"></span>
    <span class="modal-close" data-fechar="1">✕</span></div><div id="pnCorpo"></div></div>`;
  document.body.appendChild(fundo);

  $('pagePneus').addEventListener('click', ev => {
    const a = ev.target.closest('[data-cam],[data-pneu],[data-pos],[data-lote],[data-ir]');
    if (!a) return;
    if (a.dataset.cam) { atual = a.dataset.cam; render(); }
    else if (a.dataset.ir) showPage(a.dataset.ir);
    else if (a.dataset.lote) abrirLote();
    else if (a.dataset.pneu) abrirPneu(a.dataset.pneu);
    else abrirPosicao(a.dataset.pos);
  });
  fundo.addEventListener('click', ev => {
    if (ev.target.closest('[data-fechar]')) return fechar();
    const a = ev.target.closest('[data-acao],[data-desfazer]');
    if (!a) return;
    if (a.dataset.acao) escolherAcao(a.dataset.acao); else desfazer();
  });
  fundo.addEventListener('change', ev => {
    if (ev.target.name === 'entra') $('pnNovo').style.display = ev.target.value ? 'none' : '';
    if (ev.target.name === 'destino' && ctx && ctx.acao === 'montar') {
      const km = kmDoCaminhao(ev.target.value.split('|')[0]);
      ev.target.form.elements.km.value = km == null ? '' : km;
    }
  });
  fundo.addEventListener('submit', ev => { ev.preventDefault(); salvarFormulario(ev.target); });
}

if (typeof document !== 'undefined' && document.getElementById('pagePneus')) montarEstrutura();

window.Pneus = {
  async abrir() { render(); await carregar(); render(); },
  // Backup / restauração junto com o restante do app
  async exportar() { if (!daNuvem) await carregar(); return dados && dados.pneus.length ? dados : null; },
  async restaurar(copia) {
    if (!normaliza(copia).pneus.length) return null; // cópia sem pneus não apaga o controle atual
    return gravar(d => { const c = normaliza(copia); d.pneus = c.pneus; d.eventos = c.eventos; return null; });
  },
  _regras: { CONJUNTOS, posicoes, estados, aplicar, vazio, kmAberto },
};
})();
