import { useCallback, useEffect, useState } from 'react';
import './Cadastro.css';
import './Solicitacoes.css';

const ESTADO = { pronta: 'Pronta para criar', ja_tem: 'Já tem GTIN', invalida: 'Não dá para criar' };
const ESTADO_HIST = { criado: 'Criado (inativo)', criando: 'Em andamento', erro: 'Falhou (pode tentar de novo)', incerto: 'Incerto: confira no CNP' };
const quando = (d) => (d ? new Date(d).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');

// GTIN rápido: cola os códigos (um por linha), vê a prévia e cria o GTIN-13 INATIVO de cada um na GS1 (CNP). Só GTIN-13 por enquanto.
export default function Gtin({ api, exibirToast }) {
  const [texto, setTexto] = useState('');
  const [previa, setPrevia] = useState(null);
  const [marcados, setMarcados] = useState({});
  const [hist, setHist] = useState({ ativa: false, configurada: false, ambiente: 'homologacao', lista: [] });
  const [ocupado, setOcupado] = useState(false);
  const [resultado, setResultado] = useState(null);

  const carregar = useCallback(() => api('/api/solicitacoes?gtins=1').then(setHist).catch(() => {}), [api]);
  useEffect(() => { carregar(); }, [carregar]);
  const post = (corpo) => api('/api/solicitacoes', { metodo: 'POST', corpo });

  const gerarPrevia = async () => {
    setOcupado(true); setResultado(null);
    try {
      const r = await post({ acao: 'gtin-propor', texto });
      setPrevia(r); setMarcados(Object.fromEntries(r.linhas.filter((l) => l.estado === 'pronta').map((l) => [l.codigo, true])));
    } catch (e) { exibirToast(e.message, 'erro'); } finally { setOcupado(false); }
  };
  const escolhidos = previa ? previa.linhas.filter((l) => l.estado === 'pronta' && marcados[l.codigo]) : [];
  const criar = async () => {
    const aviso = hist.ambiente === 'producao' ? 'Isto cria GTINs REAIS na GS1 e consome numeração. Eles ficam inativos, mas não dá para apagar pelo sistema.' : 'Ambiente de TESTE da GS1: nada disto vale de verdade.';
    if (!window.confirm(`Criar ${escolhidos.length} GTIN-13 inativo(s)? ${aviso}`)) return;
    setOcupado(true);
    try {
      const r = await post({ acao: 'gtin-criar', itens: escolhidos.map((l) => ({ codigo: l.codigo, nome: l.descricao })) });
      setResultado(r.resultado); setPrevia(null);
      const ok = r.resultado.filter((x) => x.estado === 'criado').length;
      exibirToast(`${ok} de ${r.resultado.length} GTIN criado(s).`, ok === r.resultado.length ? 'sucesso' : 'erro'); carregar();
    } catch (e) { exibirToast(e.message, 'erro'); } finally { setOcupado(false); }
  };
  const liberar = async (id) => {
    if (!window.confirm('Só libere depois de conferir no site do CNP que este GTIN NÃO foi criado (ou já anotar o número). Liberar permite tentar de novo. Continuar?')) return;
    try { await post({ acao: 'gtin-liberar', id }); carregar(); } catch (e) { exibirToast(e.message, 'erro'); }
  };
  const copiar = async () => {
    const linhas = hist.lista.filter((g) => g.estado === 'criado' && g.ambiente === hist.ambiente).map((g) => `${g.codigo}\t${g.gtin}`).join('\n');
    try { await navigator.clipboard.writeText(linhas); exibirToast('Copiado: código e GTIN (cole numa planilha).'); } catch { exibirToast('Não consegui copiar.', 'erro'); }
  };

  return (
    <div className="cad sol fade-in">
      <section className="b-card cad-secao" aria-labelledby="gtin-novo">
        <h3 id="gtin-novo" className="brand-font">GTIN rápido (GS1)</h3>
        <p className="sol-meta">Cole os <strong>códigos</strong> dos produtos, um por linha (se quiser outro nome, use <strong>código; nome</strong>). O sistema cria o <strong>GTIN-13 inativo</strong> de cada um no Cadastro Nacional de Produtos, com a marca BISCOITÊ, o código como SKU, NCM/CEST de biscoito, "sem imagem" e "sem peso". Até 50 por vez. Produtos que já têm GTIN são pulados.</p>
        {hist.ambiente !== 'producao' && <div className="cad-erro" role="note">Ambiente de <strong>TESTE</strong> da GS1 (homologação): os números gerados aqui não valem.</div>}
        {!hist.ativa && <div className="cad-erro" role="note">A criação está <strong>desligada no servidor</strong> (GS1_ATIVO). Você pode ver a prévia, mas ainda não pode criar.</div>}
        <textarea className="b-input" rows={6} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={'8000109\n4000012\n3003028; DEG LIMOTTONE'} aria-label="Códigos dos produtos" />
        <div className="sol-botoes"><button type="button" className="b-btn" onClick={gerarPrevia} disabled={ocupado || !texto.trim()}>{ocupado && !previa ? 'Lendo…' : 'Ver prévia (não cria nada)'}</button></div>
      </section>

      {previa && (
        <section className="b-card cad-secao" aria-labelledby="gtin-previa">
          <h3 id="gtin-previa" className="brand-font">Prévia</h3>
          <ul className="hoje-lista">
            {previa.linhas.map((l) => (
              <li key={l.linha}>
                <label className="sol-incluir">
                  {l.estado === 'pronta' && <input type="checkbox" checked={!!marcados[l.codigo]} onChange={(e) => setMarcados({ ...marcados, [l.codigo]: e.target.checked })} />}
                  <strong>{l.codigo || l.original}</strong> · {ESTADO[l.estado]}
                </label>
                {l.descricao && <span>{l.descricao}</span>}
                {(l.avisos || []).map((a, k) => <em key={k} className="cad-linha__problema">{a}</em>)}
              </li>
            ))}
          </ul>
          <div className="sol-botoes"><button type="button" className="b-btn" onClick={criar} disabled={ocupado || !hist.ativa || escolhidos.length === 0}>{ocupado ? 'Criando… (pode levar um pouco)' : `Criar ${escolhidos.length} GTIN-13 inativo(s)`}</button></div>
        </section>
      )}

      {resultado && (
        <section className="b-card cad-secao" aria-live="polite">
          <h3 className="brand-font">Resultado</h3>
          <ul className="hoje-lista">{resultado.map((r) => <li key={r.codigo}><strong>{r.codigo}</strong>: {r.estado === 'criado' ? `GTIN ${r.gtin}${r.jaExistia ? ' (já existia)' : ''}` : r.estado === 'pendente' ? 'ficou para a próxima rodada: clique de novo' : `${ESTADO_HIST[r.estado] || r.estado} — ${r.erro || ''}`}</li>)}</ul>
        </section>
      )}

      <section className="b-card cad-secao" aria-labelledby="gtin-hist">
        <h3 id="gtin-hist" className="brand-font">GTINs criados</h3>
        <div className="sol-botoes"><button type="button" className="b-btn-outline" onClick={copiar} disabled={!hist.lista.some((g) => g.estado === 'criado')}>Copiar código e GTIN (para planilha)</button></div>
        {hist.lista.length === 0 ? <p className="sol-meta">Nenhum GTIN criado ainda.</p> : (
          <ul className="hoje-lista">
            {hist.lista.map((g) => (
              <li key={g.id}>
                <strong>{g.gtin || '—'}</strong> · {g.codigo} — {g.descricao} <em>({ESTADO_HIST[g.estado] || g.estado}{g.ambiente !== 'producao' ? ', TESTE' : ''})</em>
                <div className="sol-meta">{quando(g.criado_em)} · {g.origem === 'solicitacao' ? `solicitação #${g.solicitacao_id}` : g.criado_por}{g.erro ? ` · ${g.erro}` : ''}</div>
                {['erro', 'incerto', 'criando'].includes(g.estado) && <button type="button" className="b-btn-outline" onClick={() => liberar(g.id)}>Liberar para tentar de novo</button>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
