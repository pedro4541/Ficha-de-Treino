/**
 * Cantinho Belli — backend do app (Google Apps Script ligado à planilha da Cátia).
 *
 * Instalação (uma vez, no computador, entrando com a conta Google da Cátia):
 *   1. Na planilha "Cantinho Belli": Extensões → Apps Script. Apague o que estiver lá e cole este arquivo.
 *   2. Escolha a função setup no menu de cima e clique em Executar. Autorize com a conta dela.
 *   3. Implantar → Nova implantação → tipo App da Web → Executar como: eu · Quem pode acessar: qualquer pessoa.
 *   4. Copie a URL que termina em /exec e mande para o Pedro.
 * Para atualizar o código depois: Implantar → Gerenciar implantações → lápis → Versão: nova versão
 * (nunca "Nova implantação", que muda a URL).
 *
 * Os dados ficam só nesta planilha. O app conversa com este script mandando o hash da senha
 * de 6 números; sem a senha certa, o script não devolve nem grava nada.
 *
 * POST (Content-Type text/plain, corpo JSON):
 *   {acao:'status'}                         -> {ok, temSenha}
 *   {acao:'criarSenha', senha}              -> só funciona se ainda não houver senha
 *   {acao:'dados', senha}                   -> {ok, dados:{produtos, clientes, vendas, entradas, ideias, config}}
 *   {acao:'salvar', senha, ops:[...]}       -> ops: {aba, linha} grava (pelo id) ou {aba, id, apagar:true}
 *   {acao:'trocarSenha', senha, nova}
 */

var ABAS = {
  Produtos: [['id','s'],['codigo','s'],['ean','s'],['nome','s'],['marca','s'],['categoria','s'],['custo','n'],['preco','n'],['revista','n'],['validade','s'],['qtd','n']],
  Clientes: [['id','s'],['nome','s'],['tel','s'],['aniv','s'],['obs','s']],
  Vendas:   [['id','s'],['data','s'],['cid','s'],['cliente','s'],['produtos','s'],['subtotal','n'],['desconto','n'],['total','n'],['forma','s'],['emAberto','n'],['entregue','b'],['entregueEm','s'],['itens','j'],['parcelas','j']],
  Entradas: [['id','s'],['data','s'],['pid','s'],['nome','s'],['qtd','n'],['custo','n'],['brinde','b'],['origem','s']],
  Ideias:   [['id','s'],['data','s'],['texto','s'],['situacao','s'],['resposta','s']],
  Config:   [['id','s'],['valor','j']]
};
var CHAVE = { Produtos:'produtos', Clientes:'clientes', Vendas:'vendas', Entradas:'entradas', Ideias:'ideias' };

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(ABAS).forEach(function (nome) {
    var cols = ABAS[nome];
    var aba = ss.getSheetByName(nome) || ss.insertSheet(nome);
    aba.getRange(1, 1, 1, cols.length).setValues([cols.map(function (c) { return c[0]; })]).setFontWeight('bold');
    aba.setFrozenRows(1);
    cols.forEach(function (c, i) { if (c[1] === 's' || c[1] === 'j') aba.getRange(1, i + 1, aba.getMaxRows(), 1).setNumberFormat('@'); });
  });
  ss.getSheets().forEach(function (s) { if (!ABAS[s.getName()] && s.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s); });
  Logger.log('Pronto: ' + ss.getUrl());
}

function doGet() { return json_({ ok: true, app: 'Cantinho Belli' }); }

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, erro: 'pedido inválido' }); }
  var props = PropertiesService.getScriptProperties();
  var senha = props.getProperty('SENHA');
  if (req.acao === 'status') return json_({ ok: true, temSenha: !!senha });
  if (req.acao === 'criarSenha') {
    if (senha) return json_({ ok: false, erro: 'já existe senha' });
    if (!/^[0-9a-f]{64}$/.test(req.senha || '')) return json_({ ok: false, erro: 'senha inválida' });
    props.setProperty('SENHA', req.senha);
    return json_({ ok: true });
  }
  // a partir daqui precisa da senha certa
  var bloq = Number(props.getProperty('BLOQ_ATE') || 0);
  if (Date.now() < bloq) return json_({ ok: false, erro: 'bloqueado', minutos: Math.ceil((bloq - Date.now()) / 60000) });
  if (!senha || req.senha !== senha) {
    var n = Number(props.getProperty('ERROS') || 0) + 1;
    props.setProperty('ERROS', String(n));
    if (n >= 10) { props.setProperty('BLOQ_ATE', String(Date.now() + 15 * 60000)); props.setProperty('ERROS', '0'); }
    return json_({ ok: false, erro: 'senha' });
  }
  props.setProperty('ERROS', '0');
  if (req.acao === 'dados') return json_({ ok: true, dados: lerTudo_() });
  if (req.acao === 'trocarSenha') {
    if (!/^[0-9a-f]{64}$/.test(req.nova || '')) return json_({ ok: false, erro: 'senha inválida' });
    props.setProperty('SENHA', req.nova);
    return json_({ ok: true });
  }
  if (req.acao === 'salvar') {
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try { salvar_(req.ops || []); } finally { lock.releaseLock(); }
    return json_({ ok: true });
  }
  return json_({ ok: false, erro: 'ação desconhecida' });
}

function lerTudo_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var out = { config: {} };
  Object.keys(ABAS).forEach(function (nome) {
    var aba = ss.getSheetByName(nome);
    var linhas = [];
    if (aba && aba.getLastRow() > 1) {
      var cols = ABAS[nome];
      var vals = aba.getRange(2, 1, aba.getLastRow() - 1, cols.length).getValues();
      vals.forEach(function (r) {
        if (!r[0]) return;
        var o = {};
        cols.forEach(function (c, i) { o[c[0]] = ler_(r[i], c[1]); });
        linhas.push(o);
      });
    }
    if (nome === 'Config') linhas.forEach(function (o) { out.config[o.id] = o.valor; });
    else out[CHAVE[nome]] = linhas;
  });
  return out;
}

function ler_(v, t) {
  if (t === 'n') return v === '' ? 0 : Number(v) || 0;
  if (t === 'b') return v === true || String(v).toUpperCase() === 'TRUE' || v === 'sim';
  if (t === 'j') { try { return v === '' ? null : JSON.parse(v); } catch (e) { return null; } }
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return String(v);
}

function escrever_(v, t) {
  if (t === 'n') return Number(v) || 0;
  if (t === 'b') return !!v;
  if (t === 'j') return JSON.stringify(v === undefined ? null : v);
  return v === undefined || v === null ? '' : String(v);
}

function salvar_(ops) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cache = {};
  ops.forEach(function (op) {
    var cols = ABAS[op.aba];
    if (!cols) return;
    var aba = ss.getSheetByName(op.aba);
    if (!aba) { setup(); aba = ss.getSheetByName(op.aba); }
    if (!cache[op.aba]) {
      var n = aba.getLastRow() - 1;
      cache[op.aba] = n > 0 ? aba.getRange(2, 1, n, 1).getValues().map(function (r) { return String(r[0]); }) : [];
    }
    var ids = cache[op.aba];
    var id = String(op.apagar ? op.id : (op.linha && op.linha.id) || '');
    if (!id) return;
    var i = ids.indexOf(id);
    if (op.apagar) {
      if (i >= 0) { aba.deleteRow(i + 2); ids.splice(i, 1); }
      return;
    }
    var row = cols.map(function (c) { return escrever_(op.linha[c[0]], c[1]); });
    if (i >= 0) aba.getRange(i + 2, 1, 1, cols.length).setValues([row]);
    else { aba.getRange(ids.length + 2, 1, 1, cols.length).setValues([row]); ids.push(id); }
  });
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
