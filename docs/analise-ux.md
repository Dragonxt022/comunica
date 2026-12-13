# Comunica: análise de UX de todas as telas

13/12/2026 · branch `modernizacao-ui`, incluindo o que está sem commit · nenhum código foi alterado.

## Atualização: itens rápidos corrigidos (sem commit)

As tabelas abaixo descrevem a situação **antes** das correções.

- **Feitos:** 1–6, 17, 19–24 e 26–30.
- **Em parte:** no 1, a notificação continua sendo pedida no primeiro acesso (antes do tutorial), e não depois do primeiro chamado. No 17, a lista não passou a abrir em "abertos". No 30, o botão foi para o menu "⋯", sem listar o que será excluído.
- **Pendentes:** 7–12, 14–16, 18 e 25 (esforço M ou G) e **13**, que depende de escolher os nomes oficiais.
- **Muda o banco:** duas colunas novas em `users` (`push_permission_asked`, `tutorial_concluido`), criadas quando o app sobe.
- **Não conferido no app:** botão "Ativar neste aparelho" do Perfil, menu "⋯" dos inscritos, passos 3 a 6 do tutorial e o Chat sobre páginas longas.

## Como ler

- **Impacto** Alto, Médio ou Baixo para quem usa. **Esforço** P (ajuste pontual), M (várias telas ou um componente), G (reestruturação).
- **Visto**: **R** = observado com o app rodando; **C** = avaliado só pelo código; **R+C** = os dois.
- Caminhos relativos a `src/views/`.

**Como rodei:** app local sobre uma **cópia** do banco, com dados de demonstração e alguns de teste (plano, inscrições, formulário). Capturas em Edge sem janela, desktop 1366×800 e celular 390×844 emulado, como super admin; Secretaria e Imprensa em algumas telas. **Não testei:** aparelho físico, leitor de tela, navegação por teclado, envio dos formulários, arrastar e soltar, recursos de IA e WhatsApp.

## Se for fazer só cinco coisas

1. Tabelas utilizáveis no celular (item 7).
2. Pop-ups de primeiro acesso (itens 1 e 2).
3. Colunas trocadas na lista de eventos (item 3).
4. Botão de Chat cobrindo ações (item 4).
5. Erros que hoje viram página em branco com texto em inglês (item 8).

## 1. Alto impacto, pouco esforço

| # | Tela · arquivo | Hoje | Proposta | Imp. | Esf. | Visto |
|---|---|---|---|---|---|---|
| 1 | Todas · `layouts/main.ejs` | No primeiro acesso, o tutorial e o pedido "Ativar Notificações" abrem **um sobre o outro**. O tutorial ainda redireciona para "Abrir Chamado", tirando a pessoa da tela que pediu. | Uma janela por vez. Oferecer o tutorial num aviso dispensável, sem redirecionar, e pedir notificação depois do primeiro chamado. | Alto | P | R+C |
| 2 | Todas · `layouts/main.ejs`, `src/modules/push/routes.ts` | "Agora não" é guardado só na sessão: o pop-up volta a cada novo login. O estado do tutorial fica no navegador e reaparece em outro aparelho. | Gravar as duas escolhas no cadastro do usuário. Deixar um "ativar notificações" no Perfil. | Alto | P | R+C |
| 3 | Eventos, lista · `eventos/index.ejs` | A partir de 1280 px os cabeçalhos estão **trocados**: "Status" fica sobre o botão de inscrições e "Inscrições" sobre o seletor de status. | Igualar a ordem dos `<th>` à das células. | Alto | P | R+C |
| 4 | Várias · `chat/widget.ejs` | O botão flutuante "Chat" cobre ações e conteúdo: "Salvar" no município, "Criar usuário", "Salvar perfil" da IA, "Cancelar" no release, paginação das listas. | Reservar espaço no fim do conteúdo, ou mover o Chat para a barra superior no desktop. | Alto | P | R |
| 5 | Menu · `layouts/main.ejs` | O perfil Imprensa vê "Releases" no menu, clica e recebe "Acesso Negado". | Mostrar no menu só o que o perfil pode abrir. Revisar também a descrição do perfil em `admin/usuario-form.ejs` ("acesso somente à agenda e releases"), que não bate com o menu exibido. | Alto | P | R+C |
| 6 | Perfil · `perfil.ejs` | O super admin aparece com o selo "Secretaria". | Tratar `super_admin` no mapa de rótulos, com um mapa único para todo o sistema (o menu mostra "Super_admin"). | Médio | P | R+C |

## 2. Alto impacto, esforço médio ou grande

| # | Tela · arquivo | Hoje | Proposta | Imp. | Esf. | Visto |
|---|---|---|---|---|---|---|
| 7 | Celular: `eventos/index.ejs`, `eventos/historico.ejs`, `releases/index.ejs`, `admin/usuarios.ejs`, `admin/secretarias.ejs`, `admin/municipios.ejs`, `inscricoes/index.ejs`, `admin/armazenamento.ejs` | As tabelas saem pela direita. Em eventos **não se vê o status**; em releases, nem status nem ações; em usuários, nem perfil nem editar; em inscritos, o botão "Ver" some. No desktop 1366, releases já corta "Editar" e "Excluir". | No celular, trocar tabela por cartões (Solicitações já faz isso e funciona bem). No desktop, fixar a coluna de ações ou agrupá-las num menu "⋯". | Alto | M | R |
| 8 | Todas as gravações · `src/modules/*/controller.ts` | Cerca de 90 pontos respondem com texto puro ("Internal Server Error", "Erro interno"). Num envio de formulário, a pessoa cai numa página em branco e pode perder o que digitou. | Página de erro no layout, em português, e devolver o formulário preenchido com a mensagem junto ao campo. | Alto | M | C |
| 9 | Formulários longos: `solicitacoes/create.ejs`, `releases/create.ejs`, `releases/edit.ejs`, `eventos/create.ejs`, `planejamento/acao-form.ejs`, `relatorios/mensal-form.ejs` | Não há aviso ao sair nem rascunho; um toque no menu inferior descarta o texto. | Aviso ao sair com alterações e rascunho automático no navegador. | Alto | M | C |
| 10 | Celular: `planejamento/show.ejs`, `publicacao/index.ejs`, `relatorios/index.ejs`, `ia/perfil.ejs`, `artes/ativos.ejs` | Elementos saem do cartão ou da tela: botão "Editar" do plano, seletores de secretaria e de modelo de IA, "Excluir" nos elementos de arte. | Quebrar linha nos grupos de botões e usar `w-full min-w-0` nos seletores. | Alto | P–M | R |
| 11 | Kanban · `solicitacoes/index.ejs`, `eventos/index.ejs` | A mudança de coluna usa arrastar e soltar do HTML5, que costuma falhar no toque. No celular cabe uma coluna por vez. | Oferecer "Mover para…" em cada cartão e abrir em Lista no celular. Confirmar em aparelho real. | Alto | M | R+C |
| 12 | Janelas modais e campos (todo o sistema) | Nenhuma janela tem `role="dialog"`/`aria-modal`, e só algumas fecham com Esc. Muitos rótulos não estão ligados ao campo (30 campos sem rótulo em Configurações, 17 no Relatório Mensal, 13 no formulário de template). | Um componente único de janela (foco, Esc, ARIA) e `for`/`id` nos campos. Relevante para órgão público (acessibilidade). | Alto | M | R+C |

## 3. Impacto médio

| # | Tela · arquivo | Hoje | Proposta | Imp. | Esf. | Visto |
|---|---|---|---|---|---|---|
| 13 | Nomes · menu, `solicitacoes/*`, `relatorios/index.ejs`, `biblioteca/index.ejs`, `formularios/index.ejs` | O mesmo item muda de nome: Chamado / Chamados / Solicitação; Calendário / Agenda; "Relatórios" abre "Analíticos"; "Form. Inscrição" abre "Templates de Formulário". | Um nome por conceito no menu, título, botão e notificação. | Médio | P | R |
| 14 | Navegação · `layouts/main.ejs`, `index.ejs` | Três atalhos para o mesmo lugar: menu lateral, "Acesso rápido" do painel e atalhos no topo, que mudam conforme o uso. O menu tem cerca de 20 itens, sem agrupamento no bloco principal. | Agrupar o menu (Produção, Agenda, Comunicação, Sistema), tirar os atalhos do topo e pôr o que é urgente no alto do painel. | Médio | M | R+C |
| 15 | Abrir Chamado · `solicitacoes/create.ejs` | "Município" vem como "Todos os municípios", valor inválido num campo obrigatório. "Selecione pelo menos um tipo" aparece em vermelho antes de qualquer ação. "Enviar" fica apagado sem dizer o que falta. Três botões de IA antes do texto. | Pré-selecionar o município; erro só após tentar enviar; botão ativo que leva ao primeiro campo pendente; juntar a IA num botão. No celular, pôr título e tipo antes do editor. | Médio | P–M | R |
| 16 | Detalhe · `solicitacoes/show.ejs` | Seis botões de status com o mesmo peso, inclusive voltar a "Pendente" um item finalizado. Item finalizado ainda mostra o prazo como atrasado "(-61d)". Muitas confirmações usam a caixa nativa do navegador. | Destacar o próximo passo e pôr os demais em "Outros status"; esconder o atraso em itens encerrados; usar a janela do sistema. | Médio | M | R+C |
| 17 | Lista · `solicitacoes/index.ejs` | Títulos cortados ("3º ENCONTRO COM GES…") enquanto "Município" repete o mesmo valor. A ordem padrão começa pelos finalizados nos dados de teste. | Ocultar "Município" quando houver um só ou um já escolhido; dar a largura ao título; abrir em "abertos". | Médio | P | R |
| 18 | Celular, editor · `artes/modelo-form.ejs` | A barra de ferramentas fica vertical e ocupa mais de meia tela; a arte só aparece depois de muita rolagem. | Barra horizontal fixa e prévia no topo, ou avisar que a edição de modelos é para computador. | Médio | M | R |
| 19 | Celular, público · `public/inscricao-comprovante.ejs` | O comprovante tem largura fixa de 170 mm e sai **cortado**, inclusive o botão de imprimir. É a tela que o cidadão recebe. | Largura fluida na tela e 170 mm só na impressão. | Alto | P | R+C |
| 20 | Celular, público · `layouts/public.ejs` | O nome do município quebra em três linhas e o menu fica espremido. | Encurtar a marca e recolher o menu. | Médio | P | R |
| 21 | Celular · `ia/olivia.ejs` | O campo de pergunta fica cortado pela barra inferior. | Descontar a altura da barra do painel. | Médio | P | R |
| 22 | Celular, Kanban de eventos · `eventos/index.ejs` | O aviso sobre arquivar quebra em três colunas ilegíveis. | Texto corrido com o ícone em linha. | Baixo | P | R |
| 23 | Publicação · `publicacao/index.ejs` | "Marcar todas como publicadas" é o botão mais chamativo da tela, para uma ação em massa usada uma vez. | Rebaixar para link no rodapé e informar quantos itens serão marcados. | Médio | P | R |
| 24 | Login · `auth/login.ejs` | A ajuda sobre acesso está em cinza quase invisível e não há caminho para senha esquecida. | Aumentar o contraste e indicar contato ou redefinição. | Médio | P | R |
| 25 | Textos auxiliares (geral) | Muito texto em 10–11 px e cinza claro; botões de ícone e ações de tabela abaixo de 32 px. | Mínimo de 12 px e área de toque de 40 px. | Médio | M | R |

## 4. Polimento

| # | Tela · arquivo | Hoje | Proposta | Imp. | Esf. | Visto |
|---|---|---|---|---|---|---|
| 26 | `planejamento/index.ejs` | "9 **açãoões**". | "ação" / "ações". | Baixo | P | R+C |
| 27 | `public/inscricao-form.ejs` | "88 vagas **disponívelveis**". | "disponível" / "disponíveis". | Médio | P | R+C |
| 28 | `errors/404.ejs` | Tema escuro espacial e "nesta dimensão", diferente do resto. | Mesmo visual e tom do sistema. | Baixo | P | R |
| 29 | `public/release-detalhe.ejs` | Release sem texto mostra uma caixa vazia ao público. | Ocultar a caixa ou impedir publicar sem conteúdo. | Baixo | P | R |
| 30 | `inscricoes/index.ejs` | "Remover Duplicatas" ao lado de "Exportar CSV". | Mover para um menu e listar o que será excluído antes. | Baixo | P | R+C |

## Cobertura por área

| Área | Visto rodando | Só pelo código | Itens |
|---|---|---|---|
| Layout e navegação (`layouts/main`, menu, barra inferior, notificações) | desktop e celular | `layouts/blank`, `layouts/print` | 1, 2, 4, 5, 14 |
| Painel (`index.ejs`) | admin, Secretaria, Imprensa | — | 14 |
| Login, perfil, dispositivos | sim | — | 6, 24 |
| Solicitações | lista, kanban, novo, detalhe, edição | gravação e estados não exibidos | 9, 11, 15–17 |
| Eventos | lista, kanban, calendário, novo, edição, histórico | — | 3, 7, 11, 22 |
| Planejamento | lista, plano, novo, edição, ação, meta, importar (1ª etapa), impressão | revisão da importação | 9, 10, 26 |
| Publicação | sim | aba "Publicadas" | 10, 23 |
| Inscrições e formulários | hub, inscritos, configuração, detalhe, templates | — | 7, 12, 30 |
| Releases | lista, novo, edição (conteúdo vazio nos dados de teste) | — | 7, 9 |
| Biblioteca | sim (1 arte) | — | 13 |
| Estúdio de Artes | início, modelos, editor, elementos, paletas, produção (escolha do modelo) | `artes/geracao`, preenchimento na produção | 10, 18 |
| Chat | só a lista vazia | conversa e grupos | 4 |
| Olivia e Assistente IA | telas iniciais | respostas | 10, 21 |
| Relatórios | painel e formulário mensal | `relatorios/gerar`, `relatorios/mensal-print` | 9, 10, 12 |
| Admin (municípios, secretarias, usuários, configurações, armazenamento, WhatsApp) | sim; formulário de secretaria só na primeira rodada | pareamento do WhatsApp | 4, 7, 12 |
| Telas públicas e erros | agenda, matéria, ajuda, inscrição, comprovante, indisponível, 403, 404 | — | 19, 20, 27–29 |

## Fora do escopo de UX, vale conferir

- **Permissões do perfil Imprensa:** o menu expõe Solicitações, Planejamento e outras áreas. Não testei o que ele consegue fazer nelas.
- **Status antigos:** os dados de demonstração usam `em_andamento` e `concluido`, fora da lista oficial. A tela mostra o código cru e o contador "Em andamento" fica em 00. Vale verificar se a produção tem registros assim.
