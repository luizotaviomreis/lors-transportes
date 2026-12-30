// ═══════════════════════════════════════════════════════════════
// LANÇAMENTO DE VIAGENS E ABASTECIMENTOS DIRETO NO SITE
// Cards de inclusão, edição e exclusão. Cada gravação é uma transação sobre
// appdata/main que mexe só em faturamentos/abastecimentos, e um ouvinte em
// tempo real mantém a tela atualizada entre aparelhos.
// ═══════════════════════════════════════════════════════════════
window.Entradas = (() => {
  const PRODUTOS = ['Diesel', 'Arla', 'Óleo'];
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const hoje = () => new Date().toLocaleDateString('sv-SE');            // AAAA-MM-DD no fuso local
  const dataBR = d => d.split('-').reverse().join('/');
  const casas = (n, c) => Math.round(n * 10 ** c) / 10 ** c;
  const texto = n => n == null ? '' : n.toLocaleString('pt-BR', { useGrouping: false, maximumFractionDigits: 4 });
  const reais = n => 'R$ ' + n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const inteiro = n => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  const podeEditar = () => !!currentUser && currentUser.role !== 'viewer';
  // Congelamento: tudo que veio da planilha (até 30/12/2026) não tem a marca
  // `manual` e não pode ser editado nem excluído. Só o que for lançado no site.
  const congelado = r => r.manual !== true;

  // Aceita "1.861,93", "1861.93" e "286,01". `milhar`: ponto sozinho separa milhares (km e totais)
  function numero(valor, milhar) {
    let s = String(valor ?? '').replace(/[^\d.,-]/g, '');
    if (!s) return null;
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    else if (milhar && /^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }

  // ── Gravação ────────────────────────────────────────────────
  const assinaturaFat = f => [f.id, f.data, f.caminhao, f.ton, f.preco, f.total].join('|');
  const assinaturaAbast = a => [a.id, a.data, a.forn, a.caminhao, a.prod, a.qtd, a.vUnit, a.vTotal, a.km, a.pag].join('|');

  function localizar(lista, assinatura, alvo) {
    const i = lista.findIndex(r => assinatura(r) === alvo);
    if (i < 0) throw new Error('Este registro foi alterado em outro aparelho. Confira a lista e tente de novo.');
    return i;
  }

  function guardarCache() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ lancamentos, recorrentes, nextId, pagamentosSocios, faturamentos, abastecimentos, caminhoes, manutencaoProg }));
  }

  async function gravar(mudar) {
    if (!podeEditar()) throw new Error('Seu usuário é somente leitura.');
    if (navigator.onLine === false) throw new Error('Sem conexão com a internet.');
    const ref = db.collection('appdata').doc('main');
    const novo = await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const d = snap.exists ? snap.data() : {};
      const estado = {
        faturamentos: [...(d.faturamentos || faturamentos)],
        abastecimentos: [...(d.abastecimentos || abastecimentos)],
        nextId: Math.max(d.nextId || 1, nextId)
      };
      mudar(estado);
      tx.set(ref, { ...estado, updatedAt: firebase.firestore.FieldValue.serverTimestamp(), updatedBy: currentUser.email }, { merge: true });
      return estado;
    });
    faturamentos = novo.faturamentos;
    abastecimentos = novo.abastecimentos;
    nextId = novo.nextId;
    guardarCache();
    redesenhar();
    if (gdriveConfig.url && gdriveConfig.autoSync !== false) sincronizarGDrive(true);
  }

  const porData = (a, b) => a.data.localeCompare(b.data);

  // ── Atualização em tempo real ───────────────────────────────
  let pararOuvinte = null;
  const retrato = () => JSON.stringify([lancamentos, recorrentes, pagamentosSocios, faturamentos, abastecimentos, caminhoes, manutencaoProg]);

  function ouvir() {
    if (pararOuvinte) pararOuvinte();
    pararOuvinte = db.collection('appdata').doc('main').onSnapshot(snap => {
      if (!snap.exists || snap.metadata.hasPendingWrites) return;
      const antes = retrato();
      const d = snap.data();
      lancamentos      = d.lancamentos      || lancamentos;
      recorrentes      = d.recorrentes      || recorrentes;
      nextId           = d.nextId           || nextId;
      pagamentosSocios = d.pagamentosSocios || pagamentosSocios;
      faturamentos     = d.faturamentos     || faturamentos;
      abastecimentos   = d.abastecimentos   || abastecimentos;
      caminhoes        = (d.caminhoes && d.caminhoes.length) ? d.caminhoes : caminhoes;
      manutencaoProg   = d.manutencaoProg   || manutencaoProg;
      aplicarMigracoes();
      if (retrato() === antes) return;
      guardarCache();
      redesenhar();
      preencherListas();
    }, e => console.warn('Atualização em tempo real indisponível:', e));
  }

  function redesenhar() {
    const visivel = id => $(id) && $(id).style.display !== 'none';
    renderLancamentos();
    renderRecorrentes();
    updateKPIs();
    if (visivel(pages.faturamento.el)) renderFaturamento();
    if (visivel(pages.abastecimentos.el)) renderAbastecimentos();
    if (visivel(pages.frota.el)) renderFrota();
    if (visivel(pages.manutencao.el)) renderManutencao();
    if (visivel(pages.socios.el)) renderSocios();
    if (visivel(pages.pagamentos.el)) renderPagamentos();
    refreshDFCIfVisible();
  }

  // ── Botões de editar/excluir das tabelas ────────────────────
  const registros = [];
  function botoes(tipo, registro) {
    if (!podeEditar()) return '';
    if (congelado(registro)) return '<span class="ent-lock" title="Lançamento congelado" aria-label="Lançamento congelado">🔒</span>';
    const i = registros.push({ tipo, registro }) - 1;
    return `<button type="button" class="ent-bt" data-ent="${i}" data-op="editar" title="Editar" aria-label="Editar">✎</button>`
      + `<button type="button" class="ent-bt" data-ent="${i}" data-op="excluir" title="Excluir" aria-label="Excluir">🗑</button>`;
  }

  async function excluir(tipo, r) {
    if (congelado(r)) return;
    const fat = tipo === 'fat';
    const resumo = fat
      ? `a viagem de ${dataBR(r.data)} (${caminhaoNome(r.caminhao)}, ${texto(r.ton)} ton, ${reais(r.total)})`
      : `o abastecimento de ${dataBR(r.data)} (${caminhaoNome(r.caminhao)}, ${r.prod}, ${texto(r.qtd)} L)`;
    if (!confirm(`Excluir ${resumo}?\n\nIsso não pode ser desfeito.`)) return;
    const chave = fat ? 'faturamentos' : 'abastecimentos';
    const assinatura = fat ? assinaturaFat : assinaturaAbast;
    const alvo = assinatura(r);
    try {
      await gravar(e => e[chave].splice(localizar(e[chave], assinatura, alvo), 1));
      if (editando[tipo] === alvo) limpar(tipo, true);
      toast('Registro excluído.');
    } catch (err) {
      toast('NÃO excluído: ' + esc(err.message), 'error');
    }
  }

  // ── Cards ───────────────────────────────────────────────────
  const editando = { fat: null, abast: null };  // assinatura do registro em edição
  const campo = (rotulo, html, extra = '') => `<div class="form-group"><label>${rotulo}</label>${html}${extra}</div>`;
  const entrada = (nome, atributos = '') => `<input name="${nome}" autocomplete="off" ${atributos}>`;

  function montar() {
    if (!$('entCss')) {
      document.head.insertAdjacentHTML('beforeend', `<style id="entCss">
        .ent-card{background:#fff;border:1px solid var(--border);border-top:3px solid var(--green);border-radius:var(--r);padding:18px 20px;margin-bottom:20px}
        .ent-card.editando{border-top-color:var(--yellow);background:var(--yellow-lt)}
        .ent-titulo{font-family:var(--font-head);font-weight:700;font-size:15px;margin-bottom:12px}
        .ent-grade{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
        .ent-grade input,.ent-grade select,.ent-prod input{width:100%;min-width:0;background:#fff}
        .ent-dica{font-size:10px;color:var(--muted)}
        .ent-total{padding:9px 0;font-family:var(--font-head);font-size:17px;font-weight:700;color:var(--green)}
        .ent-prod{display:grid;grid-template-columns:70px 1fr 1fr 1fr;gap:8px;align-items:center;margin-top:8px}
        .ent-prod.cab{margin-top:16px;font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
        .ent-prod b{font-size:12px}
        .ent-acoes{display:flex;gap:10px;justify-content:flex-end;align-items:center;flex-wrap:wrap;margin-top:14px}
        .ent-msg{margin-right:auto;font-size:12px;color:var(--muted)}
        .ent-msg.erro{color:var(--red);font-weight:600}
        .ent-msg.ok{color:var(--green)}
        .ent-lock{font-size:11px;opacity:.45;cursor:help}
        .ent-bt{border:1px solid var(--border);background:#fff;border-radius:var(--r);padding:3px 7px;margin-left:4px;cursor:pointer;font-size:12px}
        td.ent-col{white-space:nowrap;text-align:right;width:1%}
        @media (max-width:520px){.ent-prod{grid-template-columns:48px 1fr 1fr 1fr;gap:5px}.ent-prod input{padding:8px 6px}}
      </style>`);
    }

    $('fatEntrada').innerHTML = !podeEditar() ? '' : `
      <form class="ent-card" id="fatForm" novalidate>
        <div class="ent-titulo" data-titulo></div>
        <div class="ent-grade">
          ${campo('Data', entrada('data', 'type="date"'))}
          ${campo('Caminhão', '<select name="caminhao"></select>')}
          ${campo('Toneladas', entrada('ton', 'inputmode="decimal" placeholder="0,00"'))}
          ${campo('Valor R$/ton', entrada('preco', 'inputmode="decimal" placeholder="0,00"'))}
          ${campo('Valor total', '<div class="ent-total" data-total></div>')}
        </div>
        <div class="ent-acoes">
          <span class="ent-msg" data-msg role="status"></span>
          <button type="button" class="btn" data-cancelar>Cancelar</button>
          <button type="submit" class="btn btn-success" data-salvar></button>
        </div>
      </form>`;

    $('abstEntrada').innerHTML = !podeEditar() ? '' : `
      <form class="ent-card" id="abastForm" novalidate>
        <div class="ent-titulo" data-titulo></div>
        <div class="ent-grade">
          ${campo('Data', entrada('data', 'type="date"'))}
          ${campo('Caminhão', '<select name="caminhao"></select>')}
          ${campo('Fornecedor', entrada('forn', 'list="entFornecedores" placeholder="Posto"'))}
          ${campo('Km do hodômetro', entrada('km', 'inputmode="decimal" placeholder="opcional"'), '<span class="ent-dica" data-ultimokm></span>')}
          ${campo('Pagamento', entrada('pag', 'list="entPagamentos" placeholder="opcional"'))}
        </div>
        <div class="ent-prod cab"><span>Produto</span><span>Litros</span><span>R$ / litro</span><span>Total R$</span></div>
        ${PRODUTOS.map(p => `
          <div class="ent-prod" data-prod="${p}">
            <b>${p}</b>
            <input data-c="qtd" inputmode="decimal" autocomplete="off" aria-label="${p}: litros">
            <input data-c="unit" inputmode="decimal" autocomplete="off" aria-label="${p}: valor por litro">
            <input data-c="total" inputmode="decimal" autocomplete="off" aria-label="${p}: valor total">
          </div>`).join('')}
        <datalist id="entFornecedores"></datalist>
        <datalist id="entPagamentos"></datalist>
        <div class="ent-acoes">
          <span class="ent-msg" data-msg role="status"></span>
          <button type="button" class="btn" data-cancelar>Cancelar</button>
          <button type="submit" class="btn btn-success" data-salvar></button>
        </div>
      </form>`;

    if (!podeEditar()) return;
    preencherListas();
    limpar('fat', true);
    limpar('abast', true);

    const fat = $('fatForm'), abast = $('abastForm');
    fat.addEventListener('input', e => {
      if (e.target.name === 'preco') fat.dataset.precoManual = '1';
      totalViagem();
    });
    fat.elements.caminhao.addEventListener('change', () => { sugerirPreco(); totalViagem(); });
    fat.addEventListener('submit', e => { e.preventDefault(); salvarViagem(); });
    fat.querySelector('[data-cancelar]').addEventListener('click', () => limpar('fat', true));

    abast.addEventListener('input', e => { if (e.target.dataset.c) calcularLinha(e.target); });
    abast.elements.caminhao.addEventListener('change', mostrarUltimoKm);
    abast.addEventListener('submit', e => { e.preventDefault(); salvarAbastecimento(); });
    abast.querySelector('[data-cancelar]').addEventListener('click', () => limpar('abast', true));
  }

  const ativos = () => caminhoes.filter(c => c.ativo);

  function preencherListas() {
    ['fatForm', 'abastForm'].forEach(id => {
      const sel = $(id)?.elements.caminhao;
      if (!sel) return;
      const atual = sel.value, lista = ativos();
      // Com mais de um caminhão a escolha é obrigatória, para não lançar no errado
      sel.innerHTML = (lista.length > 1 ? '<option value="">Selecione…</option>' : '')
        + lista.map(c => `<option value="${esc(c.id)}">${esc(c.nome)}</option>`).join('');
      if (lista.some(c => c.id === atual)) sel.value = atual;
    });
    const opcoes = (id, valores) => { if ($(id)) $(id).innerHTML = [...new Set(valores.filter(Boolean))].sort().map(v => `<option value="${esc(v)}">`).join(''); };
    opcoes('entFornecedores', abastecimentos.map(a => a.forn));
    opcoes('entPagamentos', ['ok', 'Dragão', ...abastecimentos.map(a => a.pag)]);
    mostrarUltimoKm();
  }

  // Limpa o card. Após incluir, mantém data, caminhão e fornecedor para o próximo lançamento
  function limpar(tipo, tudo) {
    const form = $(tipo === 'fat' ? 'fatForm' : 'abastForm');
    if (!form) return;
    editando[tipo] = null;
    form.classList.remove('editando');
    const manter = tudo ? {} : { data: form.elements.data.value, caminhao: form.elements.caminhao.value };
    if (!tudo && tipo === 'fat') manter.preco = form.elements.preco.value;
    if (!tudo && tipo === 'abast') { manter.forn = form.elements.forn.value; manter.pag = form.elements.pag.value; }
    form.reset();
    delete form.dataset.precoManual;
    form.elements.data.value = manter.data || hoje();
    if (ativos().length === 1) form.elements.caminhao.value = ativos()[0].id;
    Object.entries(manter).forEach(([k, v]) => { if (v) form.elements[k].value = v; });
    form.querySelectorAll('[data-prod]').forEach(l => { l.hidden = false; l.style.display = ''; delete l.dataset.base; });
    form.querySelector('[data-titulo]').textContent = tipo === 'fat' ? '➕ Nova viagem' : '⛽ Novo abastecimento';
    form.querySelector('[data-salvar]').textContent = tipo === 'fat' ? 'Adicionar viagem' : 'Adicionar abastecimento';
    form.querySelector('[data-cancelar]').style.display = 'none';
    mensagem(form, '');
    if (tipo === 'fat') { sugerirPreco(); totalViagem(); } else mostrarUltimoKm();
  }

  function mensagem(form, texto_, classe = '') {
    const el = form.querySelector('[data-msg]');
    el.textContent = texto_;
    el.className = 'ent-msg ' + classe;
  }

  function sugerirPreco() {
    const form = $('fatForm');
    if (!form || editando.fat || form.dataset.precoManual) return;
    const cam = form.elements.caminhao.value;
    const ultima = faturamentos.filter(f => f.caminhao === cam).sort(porData).pop();
    form.elements.preco.value = ultima ? texto(ultima.preco) : '';
  }

  function totalViagem() {
    const form = $('fatForm');
    if (!form) return;
    const ton = numero(form.elements.ton.value), preco = numero(form.elements.preco.value);
    form.querySelector('[data-total]').textContent = reais(ton > 0 && preco > 0 ? casas(ton * preco, 2) : 0);
  }

  function calcularLinha(alterado) {
    const linha = alterado.closest('[data-prod]');
    const [qtdEl, unitEl, totalEl] = ['qtd', 'unit', 'total'].map(c => linha.querySelector(`[data-c="${c}"]`));
    if (alterado.dataset.c !== 'qtd') linha.dataset.base = alterado.dataset.c;
    const qtd = numero(qtdEl.value), unit = numero(unitEl.value), total = numero(totalEl.value, true);
    if (linha.dataset.base === 'total') unitEl.value = qtd > 0 && total > 0 ? texto(casas(total / qtd, 4)) : '';
    else totalEl.value = qtd > 0 && unit > 0 ? texto(casas(qtd * unit, 2)) : '';
  }

  function mostrarUltimoKm() {
    const form = $('abastForm');
    if (!form) return;
    const cam = form.elements.caminhao.value;
    const kms = abastecimentos.filter(a => a.caminhao === cam && a.km > 0).map(a => a.km);
    form.querySelector('[data-ultimokm]').textContent = kms.length ? `Último: ${inteiro(Math.max(...kms))} km` : '';
  }

  // Envio comum: trava o botão para não duplicar com dois toques
  async function enviar(tipo, form, mudar, sucesso) {
    const botao = form.querySelector('[data-salvar]');
    botao.disabled = true;
    mensagem(form, 'Salvando…');
    try {
      await gravar(mudar);
      const eraEdicao = !!editando[tipo];
      limpar(tipo, eraEdicao);
      preencherListas();
      mensagem(form, sucesso, 'ok');
      toast(sucesso);
    } catch (err) {
      console.error(err);
      mensagem(form, 'NÃO SALVO: ' + err.message, 'erro');
    } finally {
      botao.disabled = false;
    }
  }

  function salvarViagem() {
    const form = $('fatForm');
    const data = form.elements.data.value, caminhao = form.elements.caminhao.value;
    const ton = numero(form.elements.ton.value), preco = numero(form.elements.preco.value);
    if (!data) return mensagem(form, 'Informe a data.', 'erro');
    if (!caminhao) return mensagem(form, 'Escolha o caminhão.', 'erro');
    if (!(ton > 0)) return mensagem(form, 'Informe as toneladas.', 'erro');
    if (!(preco > 0)) return mensagem(form, 'Informe o valor por tonelada.', 'erro');

    const alvo = editando.fat;
    const avisos = [];
    if (data > hoje()) avisos.push('A data está no futuro.');
    if (ton > 80) avisos.push(`${texto(ton)} toneladas numa só viagem parece muito.`);
    if (faturamentos.some(f => assinaturaFat(f) !== alvo && f.data === data && f.caminhao === caminhao && f.ton === ton))
      avisos.push('Já existe uma viagem com a mesma data, caminhão e toneladas.');
    if (avisos.length && !confirm(avisos.join('\n') + '\n\nSalvar mesmo assim?')) return;

    const registro = { data, caminhao, ton, preco, total: casas(ton * preco, 2), manual: true };
    enviar('fat', form, e => {
      if (alvo) {
        const i = localizar(e.faturamentos, assinaturaFat, alvo);
        e.faturamentos[i] = { id: e.faturamentos[i].id ?? e.nextId++, ...registro };
      } else e.faturamentos.push({ id: e.nextId++, ...registro });
      e.faturamentos.sort(porData);
    }, alvo ? 'Viagem alterada.' : `Viagem de ${dataBR(data)} incluída: ${reais(registro.total)}.`);
  }

  function salvarAbastecimento() {
    const form = $('abastForm');
    const data = form.elements.data.value, caminhao = form.elements.caminhao.value;
    const forn = form.elements.forn.value.trim(), pag = form.elements.pag.value.trim();
    const km = numero(form.elements.km.value, true);
    if (!data) return mensagem(form, 'Informe a data.', 'erro');
    if (!caminhao) return mensagem(form, 'Escolha o caminhão.', 'erro');
    if (!forn) return mensagem(form, 'Informe o fornecedor.', 'erro');
    if (km !== null && !(km >= 0)) return mensagem(form, 'Km inválido.', 'erro');

    const itens = [];
    for (const linha of form.querySelectorAll('[data-prod]')) {
      if (linha.hidden) continue;
      const [q, u, t] = ['qtd', 'unit', 'total'].map(c => linha.querySelector(`[data-c="${c}"]`).value.trim());
      if (!q && !u && !t) continue;
      const qtd = numero(q), total = numero(t, true);
      if (!(qtd > 0) || !(total > 0)) return mensagem(form, `${linha.dataset.prod}: informe os litros e o valor por litro (ou o total).`, 'erro');
      itens.push({ prod: linha.dataset.prod, qtd, vUnit: numero(u) > 0 ? numero(u) : casas(total / qtd, 4), vTotal: casas(total, 2) });
    }
    if (!itens.length) return mensagem(form, 'Preencha ao menos um produto.', 'erro');

    const alvo = editando.abast;
    const outros = abastecimentos.filter(a => assinaturaAbast(a) !== alvo);
    const avisos = [];
    if (data > hoje()) avisos.push('A data está no futuro.');
    itens.forEach(i => {
      if (outros.some(a => a.data === data && a.caminhao === caminhao && a.prod === i.prod && a.qtd === i.qtd))
        avisos.push(`Já existe ${i.prod} com a mesma data, caminhão e litros.`);
    });
    if (km !== null) {
      const doCaminhao = outros.filter(a => a.caminhao === caminhao && a.km > 0);
      const antes = doCaminhao.filter(a => a.data < data).map(a => a.km);
      const depois = doCaminhao.filter(a => a.data > data).map(a => a.km);
      if (antes.length && km < Math.max(...antes)) avisos.push(`O km é menor que um lançado antes (${inteiro(Math.max(...antes))}).`);
      else if (antes.length && km - Math.max(...antes) > 3000) avisos.push(`O km subiu ${inteiro(km - Math.max(...antes))} desde o último.`);
      if (depois.length && km > Math.min(...depois)) avisos.push(`O km é maior que um lançado em data posterior (${inteiro(Math.min(...depois))}).`);
    }
    if (avisos.length && !confirm(avisos.join('\n') + '\n\nSalvar mesmo assim?')) return;

    // O km vale para o hodômetro do Diesel; sem Diesel, fica no primeiro item
    const comKm = itens.find(i => i.prod === 'Diesel') || itens[0];
    const registrosNovos = itens.map(i => ({
      data, forn, caminhao, prod: i.prod, qtd: i.qtd, vUnit: i.vUnit, vTotal: i.vTotal,
      km: i === comKm ? km : null, manual: true, ...(pag ? { pag } : {})
    }));
    enviar('abast', form, e => {
      if (alvo) {
        const i = localizar(e.abastecimentos, assinaturaAbast, alvo);
        e.abastecimentos[i] = { id: e.abastecimentos[i].id ?? e.nextId++, ...registrosNovos[0] };
      } else registrosNovos.forEach(r => e.abastecimentos.push({ id: e.nextId++, ...r }));
      e.abastecimentos.sort((a, b) => porData(a, b) || a.prod.localeCompare(b.prod));
    }, alvo ? 'Abastecimento alterado.' : `Abastecimento de ${dataBR(data)} incluído: ${reais(registrosNovos.reduce((s, r) => s + r.vTotal, 0))}.`);
  }

  function editar(tipo, r) {
    const form = $(tipo === 'fat' ? 'fatForm' : 'abastForm');
    if (!form || congelado(r)) return;
    limpar(tipo, true);
    editando[tipo] = (tipo === 'fat' ? assinaturaFat : assinaturaAbast)(r);
    form.classList.add('editando');
    form.elements.data.value = r.data;
    // Caminhão inativo continua selecionável ao editar um registro antigo
    const sel = form.elements.caminhao;
    if (r.caminhao && ![...sel.options].some(o => o.value === r.caminhao)) sel.add(new Option(caminhaoNome(r.caminhao), r.caminhao));
    sel.value = r.caminhao;
    if (tipo === 'fat') {
      form.elements.ton.value = texto(r.ton);
      form.elements.preco.value = texto(r.preco);
      totalViagem();
    } else {
      form.elements.forn.value = r.forn || '';
      form.elements.pag.value = r.pag || '';
      form.elements.km.value = texto(r.km);
      form.querySelectorAll('[data-prod]').forEach(linha => {
        const dele = linha.dataset.prod === r.prod;
        linha.hidden = !dele;
        linha.style.display = dele ? '' : 'none';
        if (!dele) return;
        linha.querySelector('[data-c="qtd"]').value = texto(r.qtd);
        linha.querySelector('[data-c="unit"]').value = texto(r.vUnit ?? (r.vTotal && r.qtd ? casas(r.vTotal / r.qtd, 4) : null));
        linha.querySelector('[data-c="total"]').value = texto(r.vTotal == null ? null : casas(r.vTotal, 2));
        linha.dataset.base = 'unit'; // corrigir os litros recalcula o total
      });
    }
    form.querySelector('[data-titulo]').textContent = tipo === 'fat' ? '✎ Editando viagem' : '✎ Editando abastecimento';
    form.querySelector('[data-salvar]').textContent = 'Salvar alteração';
    form.querySelector('[data-cancelar]').style.display = '';
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  document.addEventListener('click', e => {
    const botao = e.target.closest('[data-ent]');
    if (!botao) return;
    const { tipo, registro } = registros[botao.dataset.ent];
    if (botao.dataset.op === 'editar') editar(tipo, registro); else excluir(tipo, registro);
  });

  function iniciar() {
    montar();
    ouvir();
  }

  return { iniciar, botoes, atualizarListas: preencherListas };
})();
