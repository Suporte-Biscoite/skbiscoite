// Verifica a Fase 1 das solicitações do ClickUp com tarefas FICTÍCIAS (origem "teste"): não toca no ClickUp,
// não cria nada no Omie nem no Nexaas. Grava e apaga linhas nas tabelas de solicitações do Neon.
// Uso: npm run verificar-solicitacoes
import assert from 'node:assert/strict';
import { sql } from '../api/_lib/db.js';
import { garantirEsquema } from '../api/_lib/schema.js';
import { chaveDoEvento } from '../api/_lib/clickup.js';
import { aprovarECriar, atualizarStatusDaTarefa, avancar, tentarDeNovo } from '../api/_lib/criacao.js';
import { gravarNcmPadrao, listarParaRevisarNcm, revisarNcm } from '../api/_lib/ncm.js';
import { lerNotaDaSolicitacao } from '../api/_lib/nota.js';
import { conferirFamilia } from '../api/_lib/familia-ia.js';
import { aplicarCorrecao, desfazerCorrecao, proporCorrecao } from '../api/_lib/correcao.js';
import { sugerirNomesDaSolicitacao } from '../api/_lib/nome-ia.js';
import { aplicarRenomeacoes, desfazerRenomeacao, proporRenomeacoes } from '../api/_lib/renomear.js';
import { processarFilaAutomatica, ROBO } from '../api/_lib/automatico.js';
import { decidir, detalharSolicitacao, editarItens, gravarConfig, lerConfig, listarSolicitacoes, receberTarefa, registrarCodigoGerado, tratarEvento } from '../api/_lib/solicitacoes.js';

await garantirEsquema();
const usuario = { email: 'teste-automatizado@skbiscoite' };
const campos = (familia) => [
  { id: 'a', name: 'Família de Produto', type: 'drop_down', value: { name: familia } },
  { id: 'b', name: 'Tipo de Identificação', type: 'drop_down', value: { name: 'Código' } },
];
const tarefa = (id, name, text, familia = 'SUPRIMENTOS') => ({ id, name, text_content: text, status: { status: 'kauã' }, custom_fields: campos(familia), date_updated: '1' });
const IDS = ['TESTE-5', 'TESTE-19', 'TESTE-DUP', 'TESTE-OUTRA', 'TESTE-ENC', 'TESTE-COD', 'TESTE-CRIA', 'TESTE-NCM', 'TESTE-NOTA', 'TESTE-AUTO1', 'TESTE-AUTO2', 'TESTE-AUTO3', 'TESTE-AUTO4', 'TESTE-AUTO5', 'TESTE-ALT', 'TESTE-FAM', 'TESTE-REUSO', 'TESTE-NOME', 'TESTE-AUTOREUSO', 'TESTE-AUTOPAREC', 'TESTE-GTIN1', 'TESTE-GTIN2', 'TESTE-GTIN3', 'TESTE-GTIN4', 'TESTE-GTIN5', 'TESTE-GTIN6'];
const limpar = async () => { await sql`DELETE FROM gtins WHERE codigo LIKE '40099%'`; await sql`DELETE FROM planilha_linhas WHERE codigo LIKE '40099%'`; await sql`DELETE FROM cadastros WHERE codigo LIKE '40099%'`; await sql`DELETE FROM omie_produtos WHERE codigo LIKE '40099%'`; await sql`DELETE FROM sync_meta WHERE chave LIKE 'auto_ultima_criacao_teste%'`; await sql`DELETE FROM cadastros WHERE descricao LIKE 'PRODUTO FICTICIO%' OR codigo IN ('7009901', '4009901')`; await sql`DELETE FROM renomeacoes WHERE codigo LIKE '99900%'`; await sql`DELETE FROM omie_produtos WHERE codigo IN ('7009901', '99998', '7009902', '99997', '4009901', '4009902', '9990001', '9990002')`; await sql`DELETE FROM correcoes_cadastro WHERE codigo = '99997'`; await sql`DELETE FROM nomes_ia_cache WHERE resultado->>'nome_original' LIKE 'TESTE NOME SUJO%'`; await sql`DELETE FROM sync_meta WHERE chave LIKE 'busca_web_teste%'`; await sql`DELETE FROM solicitacoes WHERE clickup_task_id = ANY(${IDS})`; await sql`DELETE FROM clickup_eventos WHERE task_id = ANY(${IDS})`; await sql`DELETE FROM solicitacoes_log WHERE usuario = ${usuario.email}`; };
await limpar();
const ok = (m) => console.log('  ✓', m);

try {
  console.log('Critério 1: 5 produtos na descrição -> 5 itens, prévia editável');
  const cinco = ['PRODUTO FICTICIO ALFA 1 UN', 'PRODUTO FICTICIO BETA 2 UN', 'PRODUTO FICTICIO GAMA 3 UN', 'PRODUTO FICTICIO DELTA 4 UN', 'PRODUTO FICTICIO EPSILON 5 UN'].join('\n');
  const r1 = await receberTarefa(sql, tarefa('TESTE-5', 'Cód 7000 (teste fictício)', cinco), { origem: 'teste' });
  assert.equal(r1.resultado, 'nova');
  let s = await detalharSolicitacao(sql, r1.id);
  assert.equal(s.itens.length, 5); assert.equal(s.status, 'aguardando_analise'); assert.equal(s.sugestao, 'automatica'); assert.equal(s.prefixo_codigo, '700');
  ok('5 itens lidos, prefixo 700, sugestão "automática" (mas nada é criado: status aguardando análise)');
  await editarItens(sql, usuario, r1.id, { itens: s.itens.map((i, k) => (k === 0 ? { ...i, descricao: 'produto fictício alfa editado' } : i)) });
  s = await detalharSolicitacao(sql, r1.id);
  assert.equal(s.itens[0].descricao, 'PRODUTO FICTICIO ALFA EDITADO'); assert.equal(s.editado, true);
  ok('item editado na prévia');

  console.log('Critério 2: mais de 10 itens -> fila de análise, nada criado');
  const dezenove = Array.from({ length: 19 }, (_, i) => `PRODUTO FICTICIO LOTE ${i + 1} UN`).join('\n');
  const r2 = await receberTarefa(sql, tarefa('TESTE-19', 'Cód 7000 (teste fictício)', dezenove), { origem: 'teste' });
  const s2 = await detalharSolicitacao(sql, r2.id);
  assert.equal(s2.itens.length, 19); assert.equal(s2.sugestao, 'analise'); assert.ok(s2.motivos.some((m) => m.includes('19 itens')));
  const [{ n }] = await sql`SELECT count(*)::int n FROM cadastros WHERE codigo IS NOT NULL AND usuario_email = 'clickup'`;
  assert.equal(n, 0);
  ok('19 itens -> análise; nenhuma linha criada na fila de cadastros');

  console.log('Critério 3: o mesmo evento / a mesma tarefa duas vezes não duplica');
  const again = await receberTarefa(sql, tarefa('TESTE-5', 'Cód 7000 (teste fictício)', cinco), { origem: 'teste' });
  assert.ok(['travada', 'sem-mudanca'].includes(again.resultado) || again.resultado === 'atualizada');
  const [{ c }] = await sql`SELECT count(*)::int c FROM solicitacoes WHERE clickup_task_id = 'TESTE-5'`;
  assert.equal(c, 1);
  s = await detalharSolicitacao(sql, r1.id); assert.equal(s.itens.length, 5);
  ok('tarefa repetida: 1 solicitação, 5 itens (sem duplicar)');
  const ev = { event: 'taskCreated', task_id: 'TESTE-DUP', history_items: [{ id: 'h1' }] };
  const e1 = await tratarEvento(sql, ev, chaveDoEvento(ev));
  const e2 = await tratarEvento(sql, ev, chaveDoEvento(ev));
  assert.notEqual(e1.resultado, 'duplicado'); assert.equal(e2.resultado, 'duplicado');
  const [{ ne }] = await sql`SELECT count(*)::int ne FROM clickup_eventos WHERE task_id = 'TESTE-DUP'`;
  assert.equal(ne, 1);
  ok(`evento repetido ignorado (1ª vez: ${e1.resultado}; 2ª: duplicado)`);
  const [i1, i2] = await Promise.all([receberTarefa(sql, tarefa('TESTE-DUP', 'Cód 7000 (x)', 'PRODUTO FICTICIO CORRIDA 1 UN'), { origem: 'teste' }), receberTarefa(sql, tarefa('TESTE-DUP', 'Cód 7000 (x)', 'PRODUTO FICTICIO CORRIDA 1 UN'), { origem: 'teste' })]);
  const [{ c2 }] = await sql`SELECT count(*)::int c2 FROM solicitacoes WHERE clickup_task_id = 'TESTE-DUP'`;
  assert.equal(c2, 1);
  const [{ it }] = await sql`SELECT count(*)::int it FROM solicitacao_itens WHERE solicitacao_id = (SELECT id FROM solicitacoes WHERE clickup_task_id = 'TESTE-DUP')`;
  assert.equal(it, 1);
  ok(`duas chegadas simultâneas: 1 solicitação e 1 item (${i1.resultado} / ${i2.resultado})`);

  console.log('Mesmo produto em duas solicitações');
  const rx = await receberTarefa(sql, tarefa('TESTE-OUTRA', 'Cód 7000 (outra)', 'PRODUTO FICTICIO BETA 2 UN'), { origem: 'teste' });
  const sx = await detalharSolicitacao(sql, rx.id);
  assert.equal(sx.sugestao, 'analise'); assert.ok(sx.itens[0].avisos[0].includes('Também está na solicitação'));
  ok('item repetido em outra solicitação vai para análise com aviso');

  console.log('Aprovar / recusar / pausa / modo');
  await decidir(sql, usuario, r1.id, { aprovar: true });
  s = await detalharSolicitacao(sql, r1.id); assert.equal(s.status, 'aprovada'); assert.equal(s.decidido_por, usuario.email);
  await assert.rejects(() => decidir(sql, usuario, r1.id, { aprovar: false, motivo: 'x' }));
  await assert.rejects(() => decidir(sql, usuario, r2.id, { aprovar: false, motivo: '  ' }));
  await decidir(sql, usuario, r2.id, { aprovar: false, motivo: 'Lista grande: separar por tipo' });
  ok('aprovada (sem criar nada), recusa exige motivo, decisão não se repete, tudo auditado');
  const antes = await lerConfig(sql);
  await gravarConfig(sql, usuario, { pausado: true });
  await assert.rejects(() => gravarConfig(sql, usuario, { modo: 'qualquer-coisa' }));
  assert.equal((await lerConfig(sql)).pausado, true);
  await gravarConfig(sql, usuario, { pausado: antes.pausado, modo: antes.modo }); // a configuração real nunca fica alterada pelo teste
  ok('pausa liga/desliga; modo inválido é recusado');
  const lista = await listarSolicitacoes(sql, { busca: 'teste fictício' });
  assert.ok(lista.length >= 2);
  ok('listagem com busca');
  console.log('Finalizada no ClickUp / códigos gerados');
  const enc = await receberTarefa(sql, tarefa('TESTE-ENC', 'Cód 7000 (encerrar)', 'PRODUTO FICTICIO GAMA 1 UN'), { origem: 'teste' });
  assert.equal(enc.resultado, 'nova');
  const movida = { ...tarefa('TESTE-ENC', 'Cód 7000 (encerrar)', 'PRODUTO FICTICIO GAMA 1 UN'), status: { status: 'finalizado', type: 'closed' }, date_updated: '2' };
  assert.equal((await receberTarefa(sql, movida, { origem: 'teste' })).resultado, 'encerrada');
  s = await detalharSolicitacao(sql, enc.id); assert.equal(s.status, 'finalizada_clickup'); assert.equal(s.status_clickup, 'finalizado');
  assert.equal((await receberTarefa(sql, movida, { origem: 'teste' })).resultado, 'sem-mudanca');
  const reaberta = { ...movida, status: { status: 'em progresso', type: 'custom' }, date_updated: '3' };
  await receberTarefa(sql, reaberta, { origem: 'teste' });
  s = await detalharSolicitacao(sql, enc.id); assert.equal(s.status, 'aguardando_analise');
  const jaFechada = { ...tarefa('TESTE-COD', 'Cód 7000 (x)', 'PRODUTO FICTICIO DELTA 1 UN'), status: { status: 'finalizado', type: 'closed' } };
  assert.equal((await receberTarefa(sql, jaFechada, { origem: 'teste' })).resultado, 'ignorada');
  ok('finalizada tira da fila, reaberta volta, tarefa já fechada ao chegar é ignorada');

  const cod = await receberTarefa(sql, tarefa('TESTE-COD', 'Cód 7000 (códigos)', 'PRODUTO FICTICIO EPSILON 1 UN\nPRODUTO FICTICIO ZETA 2 UN'), { origem: 'teste' });
  assert.equal((await registrarCodigoGerado(sql, { id: 900001, codigo: '7999001', descricao: 'PRODUTO FICTICIO EPSILON 1 UN' })).completa, false);
  assert.equal((await registrarCodigoGerado(sql, { id: 900002, codigo: '7999002', descricao: 'produto ficticio zeta 2 un' })).completa, true);
  assert.equal((await registrarCodigoGerado(sql, { id: 900003, codigo: '7999003', descricao: 'PRODUTO QUE NAO ESTA EM SOLICITACAO' })).vinculado, false);
  s = await detalharSolicitacao(sql, cod.id);
  assert.equal(s.status, 'concluida'); assert.deepEqual(s.itens.map((i) => i.codigo_gerado), ['7999001', '7999002']);
  assert.ok(s.historico.some((h) => h.acao === 'comentario-nao-enviado')); // teste nunca comenta no ClickUp
  ok('código gerado liga ao item pelo nome; ao completar, conclui e tenta comentar (teste não envia)');
  console.log('Aprovar -> fila -> comentário -> status (sem criar nada de verdade)');
  const SEM_PROCESSAR = { orcamentoMs: 0, catalogo: async () => {} }; // nunca chama Omie/Nexaas nos testes
  const cr = await receberTarefa(sql, tarefa('TESTE-CRIA', 'Pedido de cadastro', 'PRODUTO FICTICIO EMISSAO UM', 'SUPRIMENTOS(700)'), { origem: 'teste' });
  s = await detalharSolicitacao(sql, cr.id);
  assert.equal(s.sugestao, 'automatica', JSON.stringify(s.motivos)); assert.deepEqual(s.motivos, []); assert.equal(s.prefixo_codigo, '700');
  ok('SUPRIMENTOS(700) sem faixa no título: sem alerta, prefixo 700');
  await assert.rejects(() => aprovarECriar(sql, usuario, cr.id, SEM_PROCESSAR), /NCM/);
  s = await detalharSolicitacao(sql, cr.id); assert.equal(s.status, 'aguardando_analise'); assert.equal(s.lote_id, null);
  ok('sem NCM: não aprova e não cria nada (continua em análise)');
  await editarItens(sql, usuario, cr.id, { itens: s.itens.map((i) => ({ ...i, ncm: '49019900', entra_na_loja: false })) });
  s = await aprovarECriar(sql, usuario, cr.id, SEM_PROCESSAR);
  assert.ok(s.lote_id); assert.equal(s.cadastros.length, 1); assert.equal(s.cadastros[0].omie_status, 'pendente');
  const idLote = s.lote_id;
  s = await aprovarECriar(sql, usuario, cr.id, SEM_PROCESSAR);
  assert.equal(s.lote_id, idLote);
  const [{ qtd }] = await sql`SELECT count(*)::int AS qtd FROM cadastros WHERE descricao = 'PRODUTO FICTICIO EMISSAO UM'`;
  assert.equal(qtd, 1);
  ok('aprovar entra na fila (modo "Só analisar" não impede); aprovar de novo não duplica');
  assert.ok(s.etapas.find((e) => e.chave === 'omie').estado === 'pendente');
  // Simula o Omie e o Nexaas (o código vem da faixa 700, em sequência)
  await sql`UPDATE cadastros SET codigo = '7999801', omie_status = 'ok', nexaas_status = 'ok' WHERE lote_id = ${idLote}::uuid`;
  let chamadas = 0, falhar = true;
  const enviarComentario = async () => { chamadas++; if (falhar) throw new Error('ClickUp fora do ar'); return { enviado: true }; };
  s = await avancar(sql, usuario, cr.id, { ...SEM_PROCESSAR, enviarComentario });
  assert.equal(s.itens[0].codigo_gerado, '7999801');
  assert.equal(s.etapas.find((e) => e.chave === 'comentario').estado, 'erro');
  assert.ok(s.etapas.find((e) => e.chave === 'comentario').erro.includes('fora do ar'));
  s = await avancar(sql, usuario, cr.id, { ...SEM_PROCESSAR, enviarComentario });
  assert.equal(chamadas, 1); // não fica insistindo sozinho
  ok('falha no comentário aparece na etapa, com o motivo; não repete sozinha');
  falhar = false;
  s = await tentarDeNovo(sql, usuario, cr.id, 'comentario', { ...SEM_PROCESSAR, enviarComentario, existentes: undefined });
  assert.equal(chamadas, 2); assert.equal(s.etapas.find((e) => e.chave === 'comentario').estado, 'ok'); assert.equal(s.status, 'concluida');
  s = await avancar(sql, usuario, cr.id, { ...SEM_PROCESSAR, enviarComentario });
  s = await tentarDeNovo(sql, usuario, cr.id, 'comentario', { ...SEM_PROCESSAR, enviarComentario });
  assert.equal(chamadas, 2);
  ok('tentar de novo envia 1 comentário; repetir etapa/avançar não duplica');
  process.env.CLICKUP_STATUS_CONCLUIDO = 'finalizado';
  let trocas = 0, quebrar = true;
  const trocarStatus = async (_tarefa, novo) => { trocas++; if (quebrar) throw new Error('sem permissão'); assert.equal(novo, 'finalizado'); };
  await atualizarStatusDaTarefa(sql, cr.id, { atualizarStatus: trocarStatus });
  s = await detalharSolicitacao(sql, cr.id);
  assert.equal(s.etapas.find((e) => e.chave === 'status').estado, 'erro');
  quebrar = false;
  await atualizarStatusDaTarefa(sql, cr.id, { atualizarStatus: trocarStatus });
  await atualizarStatusDaTarefa(sql, cr.id, { atualizarStatus: trocarStatus });
  s = await detalharSolicitacao(sql, cr.id);
  assert.equal(trocas, 2); assert.equal(s.etapas.find((e) => e.chave === 'status').estado, 'ok');
  delete process.env.CLICKUP_STATUS_CONCLUIDO;
  ok('status da tarefa: falha aparece, nova tentativa funciona e só atualiza uma vez');
  console.log('NCM padrão por família e revisão');
  const nc = await receberTarefa(sql, tarefa('TESTE-NCM', 'Pedido de cadastro', 'PRODUTO FICTICIO CRIACAO DOIS\nPRODUTO FICTICIO CRIACAO TRES', 'EXTERNO(300)'), { origem: 'teste' });
  s = await aprovarECriar(sql, usuario, nc.id, SEM_PROCESSAR);
  assert.deepEqual(s.itens.map((i) => i.ncm), ['19059020', '19059020']);
  assert.ok(s.itens.every((i) => i.ncm_padrao));
  assert.ok(s.cadastros.every((c) => c.omie_status === 'pendente'));
  ok('300 sem NCM: usa o padrão 19059020 e marca para revisão');
  await assert.rejects(() => gravarNcmPadrao(sql, usuario, { 400: '123' }), /8 números/);
  await assert.rejects(() => gravarNcmPadrao(sql, usuario, { 999: '19059020' }), /desconhecida/);
  await sql`UPDATE cadastros SET codigo = '3999801', omie_id = 990001, omie_status = 'ok', nexaas_status = 'ok' WHERE lote_id = ${s.lote_id}::uuid AND linha = 1`;
  await sql`UPDATE cadastros SET codigo = '3999802', omie_id = 990002, omie_status = 'ok', nexaas_status = 'ok' WHERE lote_id = ${s.lote_id}::uuid AND linha = 2`;
  let textoComentario = '';
  s = await avancar(sql, usuario, nc.id, { ...SEM_PROCESSAR, enviarComentario: async (_sql, _id, texto) => { textoComentario = texto; return { enviado: true }; } });
  assert.ok(textoComentario.includes('3999801 - PRODUTO FICTICIO CRIACAO DOIS') && textoComentario.includes('NCM padrão aplicado (19059020)'));
  ok('comentário avisa que o NCM padrão foi aplicado');
  let fila = (await listarParaRevisarNcm(sql)).filter((i) => i.solicitacao_id === nc.id);
  assert.equal(fila.length, 2);
  const [primeiro, segundo] = fila;
  assert.equal((await revisarNcm(sql, usuario, primeiro.id, undefined, { consultar: async () => assert.fail('não deve consultar o Omie'), alterar: async () => assert.fail('não deve alterar') })).mudou, false);
  let enviado = null;
  const rev2 = await revisarNcm(sql, usuario, segundo.id, '4819.20.00', { consultar: async () => ({ descricao: 'X', valor_unitario: 12.5, unidade: 'UN' }), alterar: async (p) => { enviado = p; } });
  assert.equal(rev2.mudou, true); assert.ok(rev2.avisoNexaas === null || rev2.avisoNexaas.includes('Nexaas'));
  assert.equal(enviado.ncm, '4819.20.00'); assert.equal(enviado.valor_unitario, 12.5); assert.equal(enviado.codigo_produto, 990002);
  assert.equal((await revisarNcm(sql, usuario, segundo.id, '1', { alterar: async () => assert.fail('repetiu') })).jaRevisado, true);
  assert.equal((await listarParaRevisarNcm(sql)).filter((i) => i.solicitacao_id === nc.id).length, 0);
  ok('revisão: conferido não mexe no Omie; correção altera o Omie preservando preço; repetir não faz nada');
  console.log('Ler NCM da nota (PDF)');
  const TEXTO_NOTA = 'DADOS DOS PRODUTOS / SERVIÇOS\nCÓDIGO DESCRIÇÃO NCM/SH CST CFOP UN QUANT\n01 PAPEL HIGIENICO FICTICIO FOLHA DUPLA CAIXA COM 6.000 48181000 000 5102 un 2 167,63 335,26\n02 ITEM COM NOME DIFERENTE NA NOTA 94013000 000 5102 un 1 10,00 10,00\nDADOS ADICIONAIS\n';
  const nt = await receberTarefa(sql, tarefa('TESTE-NOTA', 'Pedido de cadastro', 'PAPEL HIGIENICO FICTICIO FOLHA DUPLA CAIXA COM 6.000\nCADEIRA FICTICIA PRETA\nPRODUTO FICTICIO SEM NOTA', 'SUPRIMENTOS(700)'), { origem: 'teste' });
  const tarefaComPdf = { attachments: [{ title: 'nota.pdf', extension: 'pdf', url: 'https://exemplo.invalido/nota.pdf' }] };
  const prender = { buscarDaTarefa: async () => tarefaComPdf, baixar: async () => Buffer.from('x'), lerPdf: async () => TEXTO_NOTA };
  process.env.OPENAI_API_KEY = 'chave-de-teste';
  let perguntas = 0;
  const iaInventa = async (produtos) => { perguntas++; return produtos.map((p) => ({ produto: p, ncm: p.startsWith('CADEIRA') ? '94013000' : '11112222' })); };
  const leitura = await lerNotaDaSolicitacao(sql, usuario, nt.id, { ...prender, ia: iaInventa });
  s = await detalharSolicitacao(sql, nt.id);
  assert.equal(perguntas, 1); assert.equal(leitura.achados, 2);
  assert.deepEqual(s.itens.map((i) => i.ncm_sugerido), ['48181000', '94013000', null]); // 11112222 foi inventado: descartado
  assert.ok(s.itens[0].ncm_fonte.startsWith('Nota, linha 1') && s.itens[1].ncm_fonte.includes('IA'));
  assert.equal(s.nota_info.itensNota.length, 2);
  ok('lê a nota: liga pelo nome, usa a IA só no que sobrou e descarta NCM que não existe na nota');
  delete process.env.OPENAI_API_KEY;
  await assert.rejects(() => lerNotaDaSolicitacao(sql, usuario, nt.id, { ...prender, buscarDaTarefa: async () => ({ attachments: [] }) }), /PDF anexada/);
  const semChave = await lerNotaDaSolicitacao(sql, usuario, nt.id, { ...prender, ia: async () => assert.fail('sem chave não chama a IA') });
  assert.equal(semChave.achados, 1);
  ok('sem PDF avisa; sem chave da IA a leitura direta continua funcionando');
  console.log('Criação automática (sempre restrita às tarefas de teste, nunca à fila real)');
  const novaAuto = (id, titulo, nome, familia) => receberTarefa(sql, tarefa(id, titulo, nome, familia), { origem: 'teste' });
  const a1 = await novaAuto('TESTE-AUTO1', 'Pedido ok', 'PRODUTO FICTICIO ROBO SIMULADO UM', 'EXTERNO(300)');
  const a2 = await novaAuto('TESTE-AUTO2', 'Pedido VETO da IA', 'PRODUTO FICTICIO ROBO SIMULADO DOIS', 'INTERNO(400)');
  const a3 = await novaAuto('TESTE-AUTO3', 'Pedido sem nota', 'PRODUTO FICTICIO ROBO SIMULADO TRES', 'SUPRIMENTOS(700)');
  const todosIds = [a1.id, a2.id, a3.id];
  const iaFalsa = async (sol) => (sol.titulo.includes('VETO') ? { ok: false, motivo: 'parece comentário' } : { ok: true, motivo: '' });
  const semNota = async () => { throw new Error('A tarefa não tem nota em PDF anexada.'); };
  const base = { ia: iaFalsa, lerNota: semNota, ids: todosIds, avancarOpcoes: SEM_PROCESSAR, chaveUltima: 'auto_ultima_criacao_teste' };
  const config = (modo, extra = {}) => ({ modo, pausado: false, intervaloMinutos: 10, limiteAutoPorDia: 500, ...extra });

  assert.equal((await processarFilaAutomatica(sql, { ...base, configExtra: config('analisar') })).avaliadas, 0);
  assert.equal((await processarFilaAutomatica(sql, { ...base, configExtra: config('automatico', { pausado: true }) })).avaliadas, 0);
  ok('modo "Só analisar" e pausa: o robô não faz nada');

  const sim = await processarFilaAutomatica(sql, { ...base, configExtra: config('simulacao') });
  assert.equal(sim.avaliadas, 3); assert.equal(sim.simuladas, 1); assert.equal(sim.paraAnalise, 2); assert.equal(sim.criadas, 0);
  s = await detalharSolicitacao(sql, a1.id); assert.equal(s.lote_id, null); assert.ok(s.auto_motivo.startsWith('Simulação'));
  s = await detalharSolicitacao(sql, a2.id); assert.ok(s.auto_motivo.startsWith('IA:') && s.auto_motivo.includes('comentário'));
  s = await detalharSolicitacao(sql, a3.id); assert.ok(s.auto_motivo.includes('NCM da nota'));
  assert.equal((await processarFilaAutomatica(sql, { ...base, configExtra: config('simulacao') })).avaliadas, 0); // não reavalia igual
  ok('simulação: avalia, registra o motivo de cada uma e não cria nada');

  const agora = Date.now();
  const rodada = await processarFilaAutomatica(sql, { ...base, agora, configExtra: config('automatico') });
  assert.equal(rodada.criadas, 1); assert.equal(rodada.paraAnalise, 0);
  s = await detalharSolicitacao(sql, a1.id);
  assert.ok(['na_fila', 'processando'].includes(s.status)); assert.equal(s.decidido_por, ROBO.email); assert.deepEqual(s.itens.map((i) => i.ncm), ['19059020']); assert.ok(s.itens[0].ncm_padrao);
  s = await detalharSolicitacao(sql, a2.id); assert.equal(s.status, 'aguardando_analise'); // a IA barrou: fica para uma pessoa
  ok('automático: cria só a que passou nas regras e na IA (NCM padrão marcado para revisão); a barrada fica para análise');

  const a4 = await novaAuto('TESTE-AUTO4', 'Pedido ok 2', 'PRODUTO FICTICIO ROBO SIMULADO QUATRO', 'INTERNO(400)');
  const a5 = await novaAuto('TESTE-AUTO5', 'Pedido ok 3', 'PRODUTO FICTICIO ROBO SIMULADO CINCO', 'EMBALAGEM(200)');
  const base2 = { ...base, ids: [a4.id, a5.id] };
  const cedo = await processarFilaAutomatica(sql, { ...base2, agora: agora + 60000, configExtra: config('automatico') });
  assert.equal(cedo.criadas, 0); assert.equal(cedo.aguardandoIntervalo, true);
  const capado = await processarFilaAutomatica(sql, { ...base2, agora: agora + 11 * 60000, configExtra: config('automatico', { limiteAutoPorDia: 1 }) });
  assert.equal(capado.criadas, 0); assert.equal(capado.aguardandoIntervalo, true);
  const depois = await processarFilaAutomatica(sql, { ...base2, agora: agora + 11 * 60000, configExtra: config('automatico') });
  assert.equal(depois.criadas, 1);
  s = await detalharSolicitacao(sql, a4.id); assert.ok(['na_fila', 'processando'].includes(s.status));
  ok('intervalo entre solicitações e limite por dia são respeitados (uma por rodada)');
  await sql`DELETE FROM sync_meta WHERE chave LIKE 'auto_ultima_criacao_teste%'`;
  console.log('Alteração de nome / ativar códigos ficam em "Outras tarefas"');
  const alt = await receberTarefa(sql, tarefa('TESTE-ALT', 'Alteração de nome Mães 2027 TESTE', 'PRODUTO ANTIGO A\nPRODUTO ANTIGO B', 'INTERNO(400)'), { origem: 'teste' });
  s = await detalharSolicitacao(sql, alt.id); assert.equal(s.rota, 'alteracao'); assert.equal(s.sugestao, 'analise');
  assert.ok((await listarSolicitacoes(sql, { tipo: 'tarefas', busca: 'Mães 2027 TESTE' })).some((x) => x.id === alt.id));
  assert.ok(!(await listarSolicitacoes(sql, { tipo: 'cadastro', busca: 'Mães 2027 TESTE' })).some((x) => x.id === alt.id));
  await assert.rejects(() => aprovarECriar(sql, usuario, alt.id, SEM_PROCESSAR), /alteração/);
  s = await detalharSolicitacao(sql, alt.id); assert.equal(s.lote_id, null); assert.equal(s.status, 'aguardando_analise');
  ok('pedido de alteração vai para "Outras tarefas", não aparece em produtos novos e não pode criar código');
  console.log('IA confere a família (GAVETEIRO pedido como SUPRIMENTOS)');
  const fam = await receberTarefa(sql, tarefa('TESTE-FAM', 'Pedido família TESTE', 'GAVETEIRO ORGANIZADOR TESTE\nPAPEL HIGIENICO TESTE', 'SUPRIMENTOS(700)'), { origem: 'teste' });
  s = await detalharSolicitacao(sql, fam.id); assert.equal(s.sugestao, 'automatica');
  const iaFam = async (_t, _f, nomes) => nomes.map((d) => (d.includes('GAVETEIRO') ? { descricao: d, prefixo: '800', confianca: 'alta', motivo: 'móvel' } : { descricao: d, prefixo: '700', confianca: 'alta', motivo: '' }));
  const rf = await conferirFamilia(sql, fam.id, { ia: iaFam });
  assert.equal(rf.divergencias, 1);
  s = await detalharSolicitacao(sql, fam.id);
  assert.equal(s.sugestao, 'analise'); assert.ok(s.motivos.some((m) => m.startsWith('IA:') && m.includes('ATIVO')));
  assert.ok(s.itens.find((i) => i.descricao.includes('GAVETEIRO')).avisos.some((a) => a.startsWith('IA: ')));
  assert.equal(s.itens.find((i) => i.descricao.includes('PAPEL')).avisos.length, 0);
  assert.equal(s.ia_familia.itens.filter((x) => x.diverge).length, 1);
  await conferirFamilia(sql, fam.id, { ia: iaFam }); // repetir não acumula avisos
  s = await detalharSolicitacao(sql, fam.id); assert.equal(s.motivos.filter((m) => m.startsWith('IA:')).length, 1);
  await conferirFamilia(sql, fam.id, { ia: async (_t, _f, nomes) => nomes.map((d) => ({ descricao: d, prefixo: '700', confianca: 'alta', motivo: '' })) });
  s = await detalharSolicitacao(sql, fam.id); assert.equal(s.sugestao, 'automatica'); assert.equal(s.motivos.length, 0);
  ok('a IA aponta item de outra família, vira alerta (sem alertas só quando some), e repetir não duplica');
  console.log('Dúvida da IA comentada na tarefa (uma vez por dúvida)');
  const duvidas = [];
  const comentarOk = async (_s, _id, texto) => { duvidas.push(texto); return { enviado: true }; };
  const iaMescla = async (_t, _f, nomes) => nomes.map((d) => ({ descricao: d, prefixo: '1010', confianca: 'alta', motivo: 'é um insumo de produção' }));
  const f1 = await receberTarefa(sql, tarefa('TESTE-FAM', 'Mesclado', 'MESCLADO CHOCOLATE AVELA TESTE', 'SUPRIMENTOS(700)'), { origem: 'teste', familiaIA: async () => { throw new Error('IA fora'); } });
  const d1 = await conferirFamilia(sql, f1.id, { ia: iaMescla, comentar: comentarOk });
  assert.equal(d1.comentario.enviado, true); assert.equal(duvidas.length, 1);
  assert.ok(duvidas[0].includes('MESCLADO CHOCOLATE AVELA') && duvidas[0].includes('1010') && duvidas[0].includes(`#${f1.id}`) && duvidas[0].includes('Suprimentos (700)'));
  const d2 = await conferirFamilia(sql, f1.id, { ia: iaMescla, comentar: comentarOk });
  assert.equal(d2.comentario.enviado, false); assert.equal(duvidas.length, 1); // mesma dúvida: não repete
  await sql`UPDATE solicitacoes SET ia_comentado_hash = NULL WHERE id = ${f1.id}`;
  const desligado = await conferirFamilia(sql, f1.id, { ia: iaMescla, comentar: async () => ({ enviado: false, motivo: 'desligado' }) });
  assert.equal(desligado.comentario.enviado, false);
  const [{ ia_comentado_hash: h1 }] = await sql`SELECT ia_comentado_hash FROM solicitacoes WHERE id = ${f1.id}`; assert.equal(h1, null); // desligado não gasta a dúvida
  const falha = await conferirFamilia(sql, f1.id, { ia: iaMescla, comentar: async () => { throw new Error('ClickUp fora'); } });
  assert.equal(falha.comentario.enviado, false);
  const d3 = await conferirFamilia(sql, f1.id, { ia: iaMescla, comentar: comentarOk });
  assert.equal(d3.comentario.enviado, true); assert.equal(duvidas.length, 2); // ligou depois: agora comenta
  ok('a IA comenta uma vez por dúvida; desligado ou falha não consome a dúvida; ao ligar, comenta');

  console.log('Produto já cadastrado no Omie: reaproveita o código certo, bloqueia o errado');
  await sql`INSERT INTO omie_produtos (codigo, descricao, descricao_norm, codigo_produto, inativo) VALUES ('7009901', 'PRODUTO FICTICIO REUSO TESTE', 'PRODUTO FICTICIO REUSO TESTE', 1234, false), ('99998', 'PRODUTO FICTICIO ERRADO TESTE', 'PRODUTO FICTICIO ERRADO TESTE', 1235, false)`;
  const ru = await receberTarefa(sql, tarefa('TESTE-REUSO', 'Reuso', 'TESTE REUSO PRODUTO FICTICIO\nPRODUTO FICTICIO ERRADO TESTE', 'SUPRIMENTOS(700)'), { origem: 'teste', familiaIA: null });
  s = await detalharSolicitacao(sql, ru.id);
  assert.ok(s.itens[0].avisos.some((a) => a.includes('reaproveitado')) && s.itens[0].parecidos[0].situacao === 'correto');
  assert.ok(s.itens[1].avisos.some((a) => a.includes('fora do padrão')));
  await editarItens(sql, usuario, ru.id, { itens: s.itens.map((i) => ({ ...i, ncm: '84198190' })) });
  await assert.rejects(() => aprovarECriar(sql, usuario, ru.id, SEM_PROCESSAR), /fora do padrão/); // 99998 bloqueia tudo, nada é criado
  assert.equal((await sql`SELECT count(*)::int AS n FROM cadastros WHERE codigo = '7009901'`)[0].n, 0);
  s = await detalharSolicitacao(sql, ru.id); assert.equal(s.lote_id, null); assert.equal(s.status, 'aguardando_analise');
  await editarItens(sql, usuario, ru.id, { itens: s.itens.filter((i) => i.descricao.includes('REUSO')).map((i) => ({ ...i, ncm: '84198190' })) });
  await aprovarECriar(sql, usuario, ru.id, SEM_PROCESSAR);
  const [cad] = await sql`SELECT * FROM cadastros WHERE codigo = '7009901'`;
  assert.equal(cad.acao, 'JaCadastrado'); assert.equal(cad.omie_status, 'ok'); assert.equal(cad.nexaas_status, 'pendente'); assert.equal(cad.familia_prefixo, '700'); assert.equal(String(cad.omie_id), '1234');
  s = await detalharSolicitacao(sql, ru.id);
  assert.equal(s.itens[0].codigo_gerado, '7009901'); assert.equal(s.itens[0].cadastro_id, cad.id);
  const { linhaDoComentario } = await import('../api/_lib/solicitacoes.js');
  assert.ok(linhaDoComentario({ codigo_gerado: '7009901', descricao: 'X', acao: 'JaCadastrado', nexaas_origem: 'criado', descricao_omie: 'PRODUTO OMIE' }).includes('já estava cadastrado no Omie; cadastrado agora no Nexaas'));
  assert.ok(linhaDoComentario({ codigo_gerado: '4000001', descricao: 'Y', acao: null }).includes('criado agora'));
  ok('nome igual com código certo é reaproveitado (Omie não é recadastrado, só o Nexaas fica na fila); código fora do padrão bloqueia tudo sem criar nada');
  console.log('Automático com produto já cadastrado: idêntico e com código certo o robô reaproveita; parecido segue para uma pessoa');
  {
    await sql`INSERT INTO omie_produtos (codigo, descricao, descricao_norm, codigo_produto, inativo) VALUES ('4009901', 'PRODUTO FICTICIO AUTO REUSO', 'PRODUTO FICTICIO AUTO REUSO', 4321, false), ('4009902', 'PRODUTO FICTICIO AUTO PARECIDO EXTRA', 'PRODUTO FICTICIO AUTO PARECIDO EXTRA', 4322, false)`;
    const misto = await receberTarefa(sql, tarefa('TESTE-AUTOREUSO', 'Pedido misto', 'PRODUTO FICTICIO AUTO REUSO\nPRODUTO FICTICIO AUTO NOVO SEIS', 'INTERNO(400)'), { origem: 'teste' });
    const parec = await receberTarefa(sql, tarefa('TESTE-AUTOPAREC', 'Pedido parecido', 'PRODUTO FICTICIO AUTO PARECIDO', 'INTERNO(400)'), { origem: 'teste' });
    s = await detalharSolicitacao(sql, misto.id); assert.equal(s.sugestao, 'automatica'); assert.equal((await detalharSolicitacao(sql, parec.id)).sugestao, 'analise');
    const baseR = { ia: async () => ({ ok: true, motivo: '' }), lerNota: async () => { throw new Error('sem nota'); }, ids: [misto.id, parec.id], avancarOpcoes: SEM_PROCESSAR, chaveUltima: 'auto_ultima_criacao_teste2' };
    const r = await processarFilaAutomatica(sql, { ...baseR, agora: Date.now() + 3600000, configExtra: config('automatico') });
    assert.equal(r.criadas, 1);
    const cads = await sql`SELECT codigo, acao, omie_status, nexaas_status FROM cadastros WHERE lote_id = (SELECT lote_id FROM solicitacoes WHERE id = ${misto.id}) ORDER BY id`;
    assert.equal(cads.length, 2); assert.equal(cads.filter((c) => c.acao === 'JaCadastrado').length, 1); assert.equal(cads.find((c) => c.acao === 'JaCadastrado').codigo, '4009901');
    assert.equal((await detalharSolicitacao(sql, parec.id)).status, 'aguardando_analise'); // parecido: fica para uma pessoa
    await sql`DELETE FROM sync_meta WHERE chave = 'auto_ultima_criacao_teste2'`;
    ok('pedido misto (1 já cadastrado + 1 novo) é tratado pelo robô: reaproveita o código certo e cria só o novo; parecido não é tratado');
  }
  console.log('GTIN-13 (GS1 SIMULADA; nenhum GTIN real é criado): produtos novos de pedido com GTIN-13 ganham o GTIN e ele volta no ClickUp');
  {
    const { ErroGs1 } = await import('../api/_lib/gs1.js');
    const { criarGtinsEmMassa, proporGtins } = await import('../api/_lib/gtins.js');
    process.env.GS1_ATIVO = '1'; process.env.CLICKUP_STATUS_CONCLUIDO = 'finalizado';
    const comEan = (ean) => [...campos('INTERNO(400)'), ...(ean ? [{ id: 'e', name: 'Tipo de EAN', type: 'drop_down', value: { name: ean } }] : [])];
    const palavra = { 1: 'ALFA', 2: 'BETA', 3: 'GAMA', 4: 'DELTA', 5: 'EPSILON', 6: 'ZETA' };
    const pedido = async (id, nome, ean) => { const w = palavra[id.slice(-1)]; const t = tarefa(id, nome, `PRODUTO FICTICIO ${w} UM\nPRODUTO FICTICIO ${w} DOIS`, 'INTERNO(400)'); t.custom_fields = comEan(ean); return receberTarefa(sql, t, { origem: 'teste' }); };
    const preparar = async (id, cods) => {
      let d = await detalharSolicitacao(sql, id);
      await editarItens(sql, usuario, id, { itens: d.itens.map((i) => ({ ...i, ncm: '19059090', entra_na_loja: false })) });
      d = await aprovarECriar(sql, usuario, id, SEM_PROCESSAR);
      const cs = await sql`SELECT id FROM cadastros WHERE lote_id = ${d.lote_id}::uuid ORDER BY id`;
      for (const [k, c] of cs.entries()) await sql`UPDATE cadastros SET codigo = ${cods[k]}, omie_status = 'ok', nexaas_status = 'ok' WHERE id = ${c.id}`;
    };
    const comentarios = [], status = [];
    const opc = (criar, extra = {}) => ({ ...SEM_PROCESSAR, enviarComentario: async () => ({ enviado: true }), atualizarStatus: async (t, st) => status.push(st), gtinOpcoes: { criar, enviar: async (_s, _i, texto) => { comentarios.push(texto); return { enviado: true }; }, ...extra } });
    let n = 0; const criaOk = async ({ sku }) => { n++; return { gtin: `790873910${String(n).padStart(4, '0')}`, status: 'INACTIVE', avisos: ['falta imagem'] }; };

    // 1) tudo certo: um GTIN por produto, um comentário, tarefa finalizada
    const p1 = await pedido('TESTE-GTIN1', 'Pedido com GTIN-13', 'GTIN-13');
    assert.equal((await detalharSolicitacao(sql, p1.id)).tipo_ean, 'GTIN-13');
    await preparar(p1.id, ['4009911', '4009912']);
    s = await avancar(sql, usuario, p1.id, opc(criaOk));
    assert.equal(n, 2); assert.equal(comentarios.length, 1); assert.match(comentarios[0], /4009911/); assert.match(comentarios[0], /GTIN-13 gerado/);
    assert.equal(s.status, 'concluida'); assert.deepEqual(status, ['finalizado']);
    s = await avancar(sql, usuario, p1.id, opc(criaOk)); // repetir nunca duplica
    assert.equal(n, 2); assert.equal(comentarios.length, 1);
    assert.equal((await sql`SELECT count(*)::int AS q FROM gtins WHERE codigo IN ('4009911','4009912')`)[0].q, 2);
    ok('GTIN-13: cada produto novo ganha um GTIN inativo, o comentário sai uma vez e a tarefa só então é finalizada; repetir não duplica');

    // 2) a GS1 falha em um produto: os códigos já saíram, a tarefa NÃO é finalizada, e ao repetir só o que falhou é criado
    status.length = 0; comentarios.length = 0; n = 0;
    const p2 = await pedido('TESTE-GTIN2', 'Pedido GTIN falha', 'GTIN-13');
    await preparar(p2.id, ['4009913', '4009914']);
    let falhar = true; const criaInstavel = async (d) => { if (d.sku === '4009914' && falhar) throw new ErroGs1('A GS1 recusou o cadastro (HTTP 422): teste', { status: 422 }); return criaOk(d); };
    s = await avancar(sql, usuario, p2.id, opc(criaInstavel));
    assert.ok(s.gtin_erro && /4009914/.test(s.gtin_erro)); assert.equal(s.status, 'processando'); assert.equal(status.length, 0); assert.equal(comentarios.length, 0); assert.ok(s.comentado_em); // códigos comentados
    falhar = false;
    s = await avancar(sql, usuario, p2.id, opc(criaInstavel));
    assert.equal(n, 2); // 4009913 criado 1x na primeira rodada + 4009914 na segunda
    assert.equal(s.status, 'concluida'); assert.equal(comentarios.length, 1); assert.deepEqual(status, ['finalizado']); assert.equal(s.gtin_erro, null);
    ok('GTIN: falha da GS1 não atrasa os códigos nem finaliza a tarefa; ao repetir cria só o que falhou');

    // 3) resposta perdida (incerto): não tenta de novo sozinho
    status.length = 0; comentarios.length = 0;
    const p3 = await pedido('TESTE-GTIN3', 'Pedido GTIN incerto', 'GTIN-13');
    await preparar(p3.id, ['4009915', '4009916']);
    let tentou = 0; const criaIncerta = async (d) => { if (d.sku === '4009915') { tentou++; throw new ErroGs1('Sem resposta da GS1.', { incerto: true }); } return criaOk(d); };
    await avancar(sql, usuario, p3.id, opc(criaIncerta)); s = await avancar(sql, usuario, p3.id, opc(criaIncerta));
    assert.equal(tentou, 1); assert.equal((await sql`SELECT estado FROM gtins WHERE codigo = '4009915'`)[0].estado, 'incerto'); assert.equal(s.status, 'processando');
    ok('GTIN: se a GS1 não responde, o estado fica "incerto" e o sistema não cria de novo sozinho (evita GTIN duplicado)');

    // 4) sem GTIN pedido, GTIN-14 ou solicitação de teste com a GS1 de verdade: nada é criado
    status.length = 0; let chamou = 0; const conta = async (d) => { chamou++; return criaOk(d); };
    const p4 = await pedido('TESTE-GTIN4', 'Pedido sem GTIN', null); await preparar(p4.id, ['4009917', '4009918']);
    s = await avancar(sql, usuario, p4.id, opc(conta)); assert.equal(chamou, 0); assert.equal(s.status, 'concluida');
    const p5 = await pedido('TESTE-GTIN5', 'Pedido GTIN-14', 'GTIN-14 (DUN)'); await preparar(p5.id, ['4009919', '4009920']);
    s = await avancar(sql, usuario, p5.id, opc(conta)); assert.equal(chamou, 0); assert.equal(s.status, 'concluida');
    ok('pedido sem GTIN ou com GTIN-14 não cria GTIN (GTIN-14 continua manual) e conclui normalmente');
    const { processarGtinsDaSolicitacao } = await import('../api/_lib/gtins.js');
    assert.deepEqual(await processarGtinsDaSolicitacao(sql, p1.id), { aplica: false, completo: true }); // concluída: não mexe
    const p6 = await pedido('TESTE-GTIN6', 'Pedido GTIN teste', 'GTIN-13'); await preparar(p6.id, ['4009921', '4009922']);
    await sql`UPDATE solicitacoes SET status = 'processando' WHERE id = ${p6.id}`;
    assert.deepEqual(await processarGtinsDaSolicitacao(sql, p6.id), { aplica: false, completo: true }); // origem teste + GS1 de verdade: nunca
    ok('solicitação de teste nunca cria GTIN na GS1 de verdade');

    // 5) tela rápida: prévia só lê; criar em massa pula quem já tem e recusa código fora do catálogo
    await sql`INSERT INTO omie_produtos (codigo, descricao, descricao_norm, codigo_produto, inativo) VALUES ('4009911', 'PRODUTO FICTICIO ALFA UM', 'PRODUTO FICTICIO ALFA UM', 3, false), ('4009930', 'PRODUTO FICTICIO MASSA UM', 'PRODUTO FICTICIO MASSA UM', 1, false), ('4009931', 'PRODUTO FICTICIO MASSA DOIS', 'PRODUTO FICTICIO MASSA DOIS', 2, false)`;
    const prev = await proporGtins(sql, '4009930\n4009931; NOME OUTRO\n4009911\n123456789');
    assert.deepEqual(prev.linhas.map((l) => l.estado), ['pronta', 'pronta', 'ja_tem', 'invalida']); assert.equal(prev.linhas[1].descricao, 'NOME OUTRO');
    assert.equal((await sql`SELECT count(*)::int AS q FROM gtins WHERE codigo IN ('4009930','4009931')`)[0].q, 0);
    n = 0; const massa = await criarGtinsEmMassa(sql, usuario, [{ codigo: '4009930' }, { codigo: '4009931', nome: 'NOME OUTRO' }, { codigo: '4009911' }, { codigo: '0000000' }], { criar: criaOk, esperaMs: 0 });
    assert.deepEqual(massa.map((r) => r.estado), ['criado', 'criado', 'criado', 'erro']); assert.equal(massa[2].jaExistia, true); assert.equal(n, 2);
    assert.equal((await sql`SELECT descricao FROM gtins WHERE codigo = '4009931'`)[0].descricao, 'NOME OUTRO');
    ok('GTIN rápido: prévia não cria nada; em massa cria só os novos, pula quem já tem e recusa código que não está no catálogo');
    // 6) EAN no Omie (SIMULADO): grava só o EAN, nunca sobrescreve outro, repetir não regrava
    const { gravarGtinNoOmie } = await import('../api/_lib/gtins.js');
    const { analisarGtins, ativarGtin } = await import('../api/_lib/gtin-ativacao.js');
    const [gA] = await sql`SELECT id, gtin FROM gtins WHERE codigo = '4009911'`; const [gB] = await sql`SELECT id, gtin FROM gtins WHERE codigo = '4009912'`;
    const omieProd = { codigo_produto: 7, codigo: '4009911', descricao: 'X', ncm: '1905.90.20', ean: '', peso_bruto: 0 }; let alt = 0;
    const consultar = async () => ({ ...omieProd }); const alterar = async (c) => { alt++; assert.equal(c.ean, gA.gtin); omieProd.ean = c.ean; };
    assert.match((await gravarGtinNoOmie(sql, gA.id, { consultar, alterar })).erro, /teste/);
    assert.equal((await gravarGtinNoOmie(sql, gA.id, { consultar, alterar, permitirTeste: true })).ok, true);
    assert.equal((await gravarGtinNoOmie(sql, gA.id, { consultar, alterar, permitirTeste: true })).jaFeito, true); assert.equal(alt, 1);
    const outroEan = async () => ({ ...omieProd, codigo: '4009912', ean: '7890000000000' });
    const rB = await gravarGtinNoOmie(sql, gB.id, { consultar: outroEan, alterar, permitirTeste: true });
    assert.equal(rB.ok, false); assert.match(rB.erro, /outro EAN/); assert.equal(alt, 1);
    ok('EAN no Omie: grava só o EAN, uma vez; EAN diferente já existente nunca é sobrescrito (vira aviso)');

    // 7) ativação: lê o que falta, sugere do Omie/ClickUp, só ativa com tudo e depois de uma pessoa confirmar
    const gs1Produto = { gtinStatusCode: 'INACTIVE', referencedFileInformations: [], tradeItemWeight: {}, tradeItemMeasurements: {}, validations: [{ message: 'falta imagem' }] };
    const ler = async () => gs1Produto;
    const omieComPeso = async () => ({ peso_bruto: 0.3, peso_liq: 0.25, altura: 10, largura: 8, profundidade: 6 });
    const an = await analisarGtins(sql, { ids: [gA.id], ler, omie: omieComPeso, buscar: async () => ({ attachments: [] }) });
    assert.deepEqual(an[0].faltando, ['imagem', 'pesoBruto', 'conteudoLiquido', 'altura', 'largura']);
    const [linha] = await sql`SELECT analise FROM gtins WHERE id = ${gA.id}`; assert.equal(linha.analise.sugestoes.pesoBrutoKg, 0.3); assert.equal(linha.analise.sugestoes.alturaCm, 10);
    let patch = null; const atualizar = async (g, corpo) => { patch = corpo; gs1Produto.gtinStatusCode = corpo.gtinStatusCode; return { status: corpo.gtinStatusCode, avisos: [] }; };
    await assert.rejects(() => ativarGtin(sql, usuario, gA.id, { pesoBrutoG: '300' }, { ler, atualizar }), /Ainda falta: imagem, conteúdo líquido, altura, largura/); assert.equal(patch, null);
    await assert.rejects(() => ativarGtin(sql, usuario, gA.id, { imagemUrl: 'http://x/a.jpg', pesoBrutoG: '300', conteudoLiquidoG: '250', alturaCm: '10', larguraCm: '8' }, { ler, atualizar }), /https/);
    const feito = await ativarGtin(sql, usuario, gA.id, { imagemUrl: 'https://x.com/a.jpg', pesoBrutoG: '300', conteudoLiquidoG: '250', alturaCm: '10', larguraCm: '8,5' }, { ler, atualizar });
    assert.equal(feito.situacao, 'ACTIVE'); assert.equal(patch.gtinStatusCode, 'ACTIVE'); assert.equal(patch.tradeItemWeight.grossWeight.value, 0.3); assert.equal(patch.tradeItemMeasurements.width.value, 8.5); assert.equal(patch.company, undefined);
    assert.equal((await sql`SELECT situacao_gs1, ativado_por FROM gtins WHERE id = ${gA.id}`)[0].ativado_por, usuario.email);
    await assert.rejects(() => ativarGtin(sql, usuario, gA.id, {}, { ler, atualizar }), /já está ativo/);
    ok('ativação: mostra o que falta, sugere peso/medidas do Omie, recusa incompleto e link sem https, ativa com tudo e não ativa duas vezes');
    // 8) planilha de cadastro (Google SIMULADO): só 300/400, só células vazias, uma vez por código
    const { registrarNaPlanilha } = await import('../api/_lib/planilha.js');
    const grade = [['', '4000078', 'DECORADO MUNDO'], ['', '', 'PRODUTO FICTICIO ALFA UM', '', 'SALGADOS', 'MARCOS', '11/12/2026', '', '', '', 'INTERNA']];
    const escritas = []; const leitor = async () => grade; const escritor = async (c) => { escritas.push(...c); };
    const rp = await registrarNaPlanilha(sql, p1.id, { ler: leitor, escrever: escritor, ativa: true });
    assert.deepEqual(rp, { aplica: true, completo: true });
    assert.deepEqual(escritas.map((c) => c.celula + '=' + c.valor).sort(), ['A4=EM PROCESSO', 'A5=EM PROCESSO', 'B4=4009911', 'B5=4009912', 'C5=PRODUTO FICTICIO ALFA DOIS', 'F5=' + (await sql`SELECT solicitante FROM solicitacoes WHERE id = ${p1.id}`)[0].solicitante, 'G5=' + escritas.find((c) => c.celula === 'G5')?.valor, 'K5=INTERNA'].filter((x) => !/=undefined|=$/.test(x)).sort());
    const antes = escritas.length; await registrarNaPlanilha(sql, p1.id, { ler: leitor, escrever: escritor, ativa: true }); assert.equal(escritas.length, antes);
    assert.deepEqual(await registrarNaPlanilha(sql, p1.id, { ler: leitor, escrever: escritor, ativa: false }), { aplica: false, completo: true });
    ok('planilha: nome já digitado recebe só status e código; produto novo vai para a primeira linha vazia; repetir não duplica; desligada não faz nada');
    // 9) lacunas: planilha que ficou pendente é detectada e refeita pela rotina, sem duplicar (Google SIMULADO, sem mexer na marca real "planilha_desde")
    const { analisarLacunas, repararLacunas } = await import('../api/_lib/lacunas.js');
    await sql`DELETE FROM planilha_linhas WHERE codigo LIKE '40099%'`;
    await sql`UPDATE solicitacoes SET planilha_em = NULL, status = 'concluida', na_fila_em = now() WHERE id = ${p1.id}`;
    const opLac = { origens: ['teste'], planilha: true, gs1: false, desde: new Date(Date.now() - 3600000).toISOString() };
    const lp = (await analisarLacunas(sql, opLac)).find((l) => l.id === 'planilha');
    assert.ok(lp && lp.itens.some((i) => i.solicitacao === p1.id), 'a planilha pendente deveria aparecer como lacuna');
    const regLacuna = (s, id) => registrarNaPlanilha(s, id, { ler: leitor, escrever: escritor, ativa: true });
    for (let k = 0; k < 5; k++) await repararLacunas(sql, { ...opLac, registrar: regLacuna, ativa: true });
    assert.ok(!(await analisarLacunas(sql, opLac)).some((l) => l.id === 'planilha' && l.itens.some((i) => i.solicitacao === p1.id)), 'depois da rotina a lacuna some');
    assert.deepEqual(await repararLacunas(sql, { ...opLac, registrar: regLacuna, ativa: false, gs1: false }), { planilha: 0, ean: 0 });
    // EAN: GTIN criado e nunca tentado no Omie é refeito pela rotina (Omie SIMULADO); o que já deu erro fica para uma pessoa
    const [gE] = await sql`INSERT INTO gtins (codigo, descricao, ambiente, gtin, estado, origem) VALUES ('4009961', 'PRODUTO FICTICIO EAN LACUNA', 'homologacao', '7890000000017', 'criado', 'manual') RETURNING id`;
    const [gF] = await sql`INSERT INTO gtins (codigo, descricao, ambiente, gtin, estado, origem, omie_ean_erro) VALUES ('4009962', 'PRODUTO FICTICIO EAN ERRO', 'homologacao', '7890000000024', 'criado', 'manual', 'O Omie já tem outro EAN') RETURNING id`;
    const tentados = []; const gravarFalso = async (s, idg) => { tentados.push(String(idg)); await s`UPDATE gtins SET omie_ean_em = now() WHERE id = ${idg}`; return { ok: true }; };
    let repE = { ean: 0 }; for (let k = 0; k < 8; k++) repE = { ean: repE.ean + (await repararLacunas(sql, { ...opLac, registrar: regLacuna, ativa: false, gs1: true, gravar: gravarFalso })).ean };
    assert.ok(tentados.includes(String(gE.id)) && !tentados.includes(String(gF.id)) && repE.ean >= 1, JSON.stringify([tentados, repE]));
    ok('lacunas: detecta planilha pendente, a rotina refaz sozinha e a lacuna some; desligada não faz nada');
    delete process.env.GS1_ATIVO;
    await assert.rejects(() => criarGtinsEmMassa(sql, usuario, [{ codigo: '4009930' }], { criar: criaOk }), /desligada/);
    ok('GTIN: sem GS1_ATIVO nada é criado');
  }
  console.log('Corrigir cadastro antigo (Omie SIMULADO; nada real é alterado)');
  {
    const omieSim = { descricao: 'MOINHO TESTE FORA DA FAIXA', inativo: 'N', codigo_produto: 555001, codigo: '99997', ncm: '84198190', unidade: 'UN', valor_unitario: 0 };
    const chamadas = [];
    const consultar = async () => ({ ...omieSim });
    const alterar = async (c) => { chamadas.push(['alterar', c]); };
    const situacao = async (c) => { chamadas.push(['situacao', c]); };
    const semMovimento = async () => ({ saldo: 0, reservado: 0, pendente: 0 });
    const nexaasNao = async () => null;
    await sql`INSERT INTO omie_produtos (codigo, descricao, descricao_norm, codigo_produto, inativo) VALUES ('99997', 'MOINHO TESTE FORA DA FAIXA', 'MOINHO TESTE FORA DA FAIXA', 555001, false)`;

    await assert.rejects(() => proporCorrecao(sql, usuario, '7004083', { consultar, estoque: semMovimento, nexaas: nexaasNao }), /segue o padrão/);
    const bloq = await proporCorrecao(sql, usuario, '99997', { consultar, estoque: async () => ({ saldo: 5, reservado: 0, pendente: 0 }), nexaas: nexaasNao });
    assert.equal(bloq.estado, 'bloqueada'); assert.ok(bloq.bloqueios[0].includes('saldo'));
    await sql`DELETE FROM correcoes_cadastro WHERE codigo = '99997'`;

    const prop = await proporCorrecao(sql, usuario, '99997', { solicitacaoId: null, consultar, estoque: semMovimento, nexaas: async () => ({ product_id: 77, name: '99997 - MOINHO' }) });
    assert.equal(prop.estado, 'proposta'); assert.equal(prop.depois.descricao, 'CADASTRO ERRADO - MOINHO TESTE FORA DA FAIXA (INATIVO)');
    assert.deepEqual(prop.nao_verificado, ['movimentações', 'pedidos e notas']); assert.equal(prop.nexaas.existe, true); assert.equal(prop.antes.codigo_produto, 555001);
    await assert.rejects(() => proporCorrecao(sql, usuario, '99997', { consultar, estoque: semMovimento, nexaas: nexaasNao }), /Já existe uma correção/);
    assert.equal(chamadas.length, 0); // propor é só leitura

    delete process.env.OMIE_CORRECAO_ATIVA;
    await assert.rejects(() => aplicarCorrecao(sql, usuario, prop.id, { consultar, alterar, situacao }), /desligada/);
    process.env.OMIE_CORRECAO_ATIVA = '1';
    try {
      await assert.rejects(() => aplicarCorrecao(sql, usuario, prop.id, { consultar, alterar, situacao }), /Confirme que conferiu/);
      assert.equal(chamadas.length, 0);
      // O passo 2 falha uma vez: o passo 1 não repete.
      let falhou = false;
      const situacaoFalha = async (c) => { if (!falhou) { falhou = true; throw new Error('Omie fora do ar'); } chamadas.push(['situacao', c]); };
      await assert.rejects(() => aplicarCorrecao(sql, usuario, prop.id, { confirmouConferencia: true, consultar, alterar, situacao: situacaoFalha }), /fora do ar/);
      assert.equal((await sql`SELECT estado FROM correcoes_cadastro WHERE id = ${prop.id}`)[0].estado, 'erro');
      const feita = await aplicarCorrecao(sql, usuario, prop.id, { confirmouConferencia: true, consultar: async () => ({ ...omieSim, descricao: 'MOINHO TESTE FORA DA FAIXA' }), alterar, situacao: situacaoFalha });
      assert.equal(feita.estado, 'aplicada'); assert.equal(feita.aprovado_por, usuario.email);
      assert.equal(chamadas.filter((c) => c[0] === 'alterar').length, 1); // renomear só uma vez
      assert.deepEqual(chamadas.find((c) => c[0] === 'alterar')[1], { codigo_produto: 555001, codigo: '99997', unidade: 'UN', ncm: '84198190', valor_unitario: 0, descricao: 'CADASTRO ERRADO - MOINHO TESTE FORA DA FAIXA (INATIVO)' });
      assert.deepEqual(chamadas.find((c) => c[0] === 'situacao')[1], { codigo_produto: 555001, inativo: 'S' });
      const [esp] = await sql`SELECT descricao, inativo FROM omie_produtos WHERE codigo = '99997'`; assert.equal(esp.inativo, true); assert.ok(esp.descricao.startsWith('CADASTRO ERRADO'));
      assert.equal((await aplicarCorrecao(sql, usuario, prop.id, { consultar, alterar, situacao })).estado, 'aplicada'); // repetir não faz nada
      assert.equal(chamadas.filter((c) => c[0] === 'alterar').length, 1);
      const des = await desfazerCorrecao(sql, usuario, prop.id, { alterar, situacao });
      assert.equal(des.estado, 'desfeita');
      assert.deepEqual(chamadas.filter((c) => c[0] === 'alterar').pop()[1].descricao, 'MOINHO TESTE FORA DA FAIXA');
      assert.deepEqual(chamadas.filter((c) => c[0] === 'situacao').pop()[1], { codigo_produto: 555001, inativo: 'N' });
      const [volta] = await sql`SELECT descricao, inativo FROM omie_produtos WHERE codigo = '99997'`; assert.equal(volta.inativo, false); assert.equal(volta.descricao, 'MOINHO TESTE FORA DA FAIXA');
    } finally { delete process.env.OMIE_CORRECAO_ATIVA; }
    ok('correção: só lê ao propor; bloqueia com saldo; exige confirmação do que não dá para verificar; cada passo no Omie roda uma vez; auditoria e desfazer funcionam');
  }

  console.log('Nome sujo: IA sugere (pesquisa simulada), pessoa decide, nome original fica guardado');
  {
    const nome = await receberTarefa(sql, tarefa('TESTE-NOME', 'Cadastro máquina', 'TESTE NOME SUJO S40 SUPREMA 3GR BIANCA', 'ATIVO(800)'), { origem: 'teste', familiaIA: null });
    let pesquisas = 0;
    const pesquisar = async () => { pesquisas++; return { texto: 'La Spaziale S40 Suprema', fontes: [{ url: 'https://exemplo.com/s40', titulo: 'S40' }] }; };
    const organizar = async () => ({ identificado: true, nome_sugerido: 'Maquina de Cafe La Spaziale S40 Suprema 3 Grupos', marca: 'La Spaziale', modelo: 'S40 Suprema', familia_sugerida: '800', confianca: 'alta', resumo: 'ok', ncm_provavel: '' });
    const estilo = { geral: [], porFamilia: {} };
    const r = await sugerirNomesDaSolicitacao(sql, usuario, nome.id, { contador: 'busca_web_teste', estilo, pesquisar, organizar });
    assert.equal(r.sugeridos, 1); assert.equal(pesquisas, 1);
    s = await detalharSolicitacao(sql, nome.id);
    assert.equal(s.itens[0].nome_ia.nome_sugerido, 'MAQUINA DE CAFE LA SPAZIALE S40 SUPREMA 3 GRUPOS'); assert.equal(s.itens[0].descricao, 'TESTE NOME SUJO S40 SUPREMA 3GR BIANCA'); // a IA nunca troca sozinha
    await sugerirNomesDaSolicitacao(sql, usuario, nome.id, { contador: 'busca_web_teste', estilo, pesquisar, organizar });
    assert.equal(pesquisas, 1); // segunda vez: cache
    await sql`DELETE FROM nomes_ia_cache WHERE resultado->>'nome_original' LIKE 'TESTE NOME SUJO%'`;
    const limite = await sugerirNomesDaSolicitacao(sql, usuario, nome.id, { contador: 'busca_web_teste', estilo, pesquisar, organizar, limiteDia: 0 });
    assert.ok(limite.erros[0].includes('Limite diário')); assert.equal(pesquisas, 1);
    // pessoa aceita: troca o nome e guarda o original (round-trip pelo editar), que segue para o cadastro
    const it = s.itens[0];
    await editarItens(sql, usuario, nome.id, { itens: [{ ...it, nome_original: it.descricao, descricao: it.nome_ia.nome_sugerido, nome_ia: { ...it.nome_ia, decisao: 'aceito' }, ncm: '84198190' }] });
    s = await detalharSolicitacao(sql, nome.id);
    assert.equal(s.itens[0].nome_original, 'TESTE NOME SUJO S40 SUPREMA 3GR BIANCA'); assert.equal(s.itens[0].nome_ia.decisao, 'aceito');
    assert.equal(s.itens[0].descricao, 'MAQUINA DE CAFE LA SPAZIALE S40 SUPREMA 3 GRUPOS');
    const { linhaDoComentario } = await import('../api/_lib/solicitacoes.js');
    assert.ok(linhaDoComentario({ codigo_gerado: '8000001', descricao: s.itens[0].descricao, nome_original: s.itens[0].nome_original, acao: null }).includes('[nome na nota: TESTE NOME SUJO S40 SUPREMA 3GR BIANCA]'));
    ok('a IA sugere com fonte e confiança, não troca sozinha, usa cache, respeita o limite diário e o nome da nota fica guardado');
  }
  console.log('Renomear códigos (Omie e Nexaas SIMULADOS; nada real é alterado)');
  {
    await sql`INSERT INTO omie_produtos (codigo, descricao, descricao_norm, codigo_produto, inativo) VALUES ('9990001', 'PRODUTO TESTE NOME VELHO', 'PRODUTO TESTE NOME VELHO', 7001, false), ('9990002', 'PRODUTO TESTE SEM NEXAAS', 'PRODUTO TESTE SEM NEXAAS', 7002, false)`;
    const omie = { 9990001: { codigo_produto: 7001, codigo: '9990001', descricao: 'PRODUTO TESTE NOME VELHO', unidade: 'UN', ncm: '84198190', valor_unitario: 0, inativo: 'N' }, 9990002: { codigo_produto: 7002, codigo: '9990002', descricao: 'PRODUTO TESTE SEM NEXAAS', unidade: 'UN', ncm: '84198190', valor_unitario: 0, inativo: 'N' } };
    const nexaas = { 9990001: { id: 501, nome: 'PRODUTO TESTE NOME VELHO' } };
    const chamadas = [];
    const consultar = async (f) => ({ ...(omie[f.codigo] || Object.values(omie).find((o) => o.codigo_produto === f.codigo_produto) || {}) });
    const sku = async (c) => (nexaas[c] ? { product_id: nexaas[c].id, name: c + ' - ' + nexaas[c].nome } : null);
    const produtoNexaas = async (id) => ({ id, name: Object.values(nexaas).find((n) => n.id === Number(id)).nome });
    const alterar = async (c) => { chamadas.push(['omie', c.descricao]); omie[c.codigo].descricao = c.descricao; };
    const renomearNexaas = async (id, nome) => { chamadas.push(['nexaas', nome]); Object.values(nexaas).find((n) => n.id === Number(id)).nome = nome; };
    const lerDeps = { consultar, sku, produtoNexaas };
    const texto = '9990001; Produto Teste Nome Novo\n9990002\tProduto Teste Sem Nexaas Novo\n9990003; NAO EXISTE\nlixo';
    const prev = await proporRenomeacoes(sql, usuario, texto, { ...lerDeps, consultar: async (f) => (f.codigo === '9990003' ? null : consultar(f)) });
    assert.deepEqual(prev.linhas.map((l) => l.estado), ['proposta', 'proposta', 'invalida', 'invalida']);
    assert.ok(prev.linhas[1].avisos.some((a) => a.includes('Não existe no Nexaas')));
    assert.equal(chamadas.length, 0); // propor é só leitura
    const ids = prev.linhas.filter((l) => l.estado === 'proposta').map((l) => l.id);
    const repetida = await proporRenomeacoes(sql, usuario, '9990001; Outro Nome', lerDeps);
    assert.equal(repetida.linhas[0].estado, 'invalida'); assert.match(repetida.linhas[0].avisos[0], /em aberto/);
    delete process.env.RENOMEAR_ATIVO;
    await assert.rejects(() => aplicarRenomeacoes(sql, usuario, ids, { ...lerDeps, alterar, renomearNexaas }), /desligada/);
    process.env.RENOMEAR_ATIVO = '1';
    try {
      // O Nexaas falha uma vez: o passo do Omie não repete.
      let falhou = false;
      const nexaasFalha = async (id, nome) => { if (!falhou) { falhou = true; throw new Error('Nexaas fora do ar'); } return renomearNexaas(id, nome); };
      const r1 = await aplicarRenomeacoes(sql, usuario, ids, { ...lerDeps, alterar, renomearNexaas: nexaasFalha });
      assert.deepEqual(r1.map((x) => x.estado), ['erro', 'aplicada']); assert.match(r1[0].erro, /fora do ar/);
      assert.equal(chamadas.filter((c) => c[0] === 'omie').length, 2);
      const r2 = await aplicarRenomeacoes(sql, usuario, ids, { ...lerDeps, alterar, renomearNexaas: nexaasFalha });
      assert.deepEqual(r2.map((x) => x.estado), ['aplicada', 'aplicada'], JSON.stringify(r2));
      assert.equal(chamadas.filter((c) => c[0] === 'omie').length, 2); // o Omie não repetiu
      assert.equal(chamadas.filter((c) => c[0] === 'nexaas').length, 1);
      assert.equal(nexaas[9990001].nome, 'PRODUTO TESTE NOME NOVO');
      const [esp] = await sql`SELECT descricao FROM omie_produtos WHERE codigo = '9990001'`; assert.equal(esp.descricao, 'PRODUTO TESTE NOME NOVO');
      const des = await desfazerRenomeacao(sql, usuario, ids[0], { alterar, renomearNexaas });
      assert.equal(des.estado, 'desfeita'); assert.equal(omie[9990001].descricao, 'PRODUTO TESTE NOME VELHO'); assert.equal(nexaas[9990001].nome, 'PRODUTO TESTE NOME VELHO');
      const [volta] = await sql`SELECT descricao FROM omie_produtos WHERE codigo = '9990001'`; assert.equal(volta.descricao, 'PRODUTO TESTE NOME VELHO');
      const [aud] = await sql`SELECT aprovado_por, desfeito_por FROM renomeacoes WHERE id = ${ids[0]}`; assert.equal(aud.aprovado_por, usuario.email); assert.equal(aud.desfeito_por, usuario.email);
    } finally { delete process.env.RENOMEAR_ATIVO; }
    ok('renomear: propor só lê e acusa problemas; desligado não altera; o Omie roda uma vez e o Nexaas pode ser repetido; sem Nexaas altera só o Omie; desfazer devolve os dois; auditoria');
  }
  console.log('\nTUDO OK');
} catch (erro) {
  console.error(`FALHOU: ${erro.message}`);
  process.exitCode = 1;
} finally {
  await limpar();
  console.log('(linhas de teste apagadas)');
  process.exit(process.exitCode ?? 0);
}
