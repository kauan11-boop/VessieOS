import { mkdir, writeFile } from 'node:fs/promises';

const categories = [
  {
    name: 'Design visual e identidade Windows 10', count: 90,
    subjects: ['Taskbar e grupos de aplicativos', 'Menu Iniciar e tiles', 'Painel de pesquisa', 'Centro de notificações', 'Janelas do sistema', 'Área de trabalho e ícones', 'Tela de login', 'Tela de boot', 'Menus contextuais', 'Chrome visual global'],
    checks: ['usa tokens de cores centralizados sem tons conflitantes', 'mantém contraste de texto e controles', 'preserva alinhamento e hierarquia visual', 'usa dimensões coerentes com a linguagem compacta do Windows 10', 'distingue hover, foco, seleção e estado ativo', 'mantém rótulos e ícones legíveis', 'evita sombras e blur excessivos', 'respeita o tema atual em todos os estados', 'se adapta à orientação estreita sem sobreposição'],
  },
  {
    name: 'Temas, CSS e sistema de cores', count: 70,
    subjects: ['Tokens :root', 'Persistência de settings.dark', 'Atributo data-theme', 'Paleta escura', 'Paleta clara alternativa', 'Inputs e selects', 'Botões e links', 'Notificações e painéis', 'CSS dos aplicativos', 'Papel de parede e overlay'],
    checks: ['define estados escuro e claro explicitamente', 'reage imediatamente à alteração da preferência', 'restaura o valor correto após reload', 'não deixa cores fixas ilegíveis', 'preserva foco visível', 'mantém contraste em hover e desabilitado', 'funciona com dados locais existentes'],
  },
  {
    name: 'Shell, Desktop, Taskbar e Start Menu', count: 70,
    subjects: ['Desktop', 'Ícones do Desktop', 'Taskbar inferior', 'Taskbar superior', 'Taskbar lateral esquerda', 'Taskbar lateral direita', 'Start Menu fixados', 'Start Menu todos os apps', 'Busca da shell', 'Window manager'],
    checks: ['abre e fecha sem estado residual', 'usa a área útil depois de descontar a taskbar', 'mantém foco e seleção corretos', 'conserva ações por mouse e teclado', 'permanece dentro do viewport', 'atualiza indicadores de execução', 'preserva estados ao alternar painéis'],
  },
  {
    name: 'Aplicativos e interfaces internas', count: 100,
    subjects: ['Vessie IA', 'Browser', 'Discord', 'Explorer', 'Game Hub', 'Emulator EXE', 'Runtime Dashboard', 'Settings', 'Stores', 'Task Manager, Terminal, GPU, VessieLang e produtividade'],
    checks: ['aplica a paleta e tokens da shell', 'tem estados de carregamento e erro honestos', 'mantém inputs e selects legíveis', 'não perde controles no redimensionamento', 'tem estado vazio utilizável', 'mantém rolagem interna sem overflow horizontal', 'preserva o contrato funcional real e não finge sucesso', 'limpa timers e listeners no unmount', 'rotula ações e estados para tecnologia assistiva', 'continua funcional em janelas simultâneas'],
  },
  {
    name: 'Responsividade e dimensionamento', count: 60,
    subjects: ['320x568', '375x667', '390x844', '768x1024', '1024x768', '1280x720', '1366x768', '1600x900', '1920x1080', '2560x1440'],
    checks: ['shell e taskbar sem overflow horizontal', 'menu Iniciar cabe e rola dentro do viewport', 'janela e painel sem corte de conteúdo', 'inputs e botões continuam alcançáveis', 'layout conserva hierarquia e espaçamento', 'orientação e viewport útil não escondem ações'],
  },
  {
    name: 'Acessibilidade e interação', count: 50,
    subjects: ['Taskbar', 'Start Menu', 'Pesquisa', 'Janela', 'Controles de janela', 'Formulários', 'Notificações', 'Menus contextuais', 'Canvas do emulador', 'Motion e contraste'],
    checks: ['nome acessível e semântico adequado', 'ordem e indicador de foco de teclado', 'ativação por Enter/Espaço quando aplicável', 'estado exposto por ARIA sem padrões contraditórios', 'comportamento previsível com redução de movimento'],
  },
  {
    name: 'Performance e consumo de recursos', count: 50,
    subjects: ['Bundle de entrada', 'CSS importado inicialmente', 'Lazy loading dos apps', 'Drag e resize', 'Relógios e intervalos', 'Janelas minimizadas', 'Blur e transparência', 'Amostragem de telemetria', 'Emulador e frame', 'Imagens e wallpapers'],
    checks: ['mede baseline antes de atribuir regressão', 'evita trabalho repetido por frame/render', 'cancela recursos ao desmontar ou parar', 'usa budgets reais e observáveis', 'degrada efeitos sem quebrar a função em hardware modesto'],
  },
  {
    name: 'Arquitetura e qualidade do código', count: 40,
    subjects: ['Registro de apps', 'AppApi e props', 'Window manager', 'Hooks de lifecycle', 'Persistência da shell', 'Shared filesystem', 'Runtime emulator', 'Plugins', 'CSS por módulo', 'TypeScript e scripts'],
    checks: ['responsabilidade e consumidor são explícitos', 'tipos refletem contrato real', 'não duplica estado fonte da verdade', 'falhas são propagadas ou exibidas sem sucesso fabricado'],
  },
  {
    name: 'Persistência e integrações', count: 30,
    subjects: ['Settings', 'Pins e recentes', 'Explorer filesystem', 'Vessie IA base URL', 'Backend remoto', 'Discord OAuth e bridge', 'MCP gateway', 'Game Hub e saves', 'Runtime local', 'Wallpaper customizado'],
    checks: ['valida dados lidos antes de aplicar', 'usa fallback e mensagens claros', 'documenta dependência externa e estado verificável'],
  },
  {
    name: 'Segurança e estabilidade', count: 20,
    subjects: ['Sanitização HTML', 'postMessage do emulador', 'Bridge do Game Hub', 'Iframes externos', 'URLs de imagem e rede', 'CSP e headers', 'OAuth tokens', 'Arquivos importados', 'Storage local', 'Error boundaries'],
    checks: ['valida origem, source e token onde exigido', 'aplica limites e falha fechada sem mascarar erro'],
  },
  {
    name: 'Build, CI/CD e GitHub Pages', count: 20,
    subjects: ['npm ci e lockfile', 'typecheck', 'npm test', 'vite build', 'dist/index.html e dist/emu.html', 'manifesto e WASM em dist', 'budget do chunk público', 'CI workflow', 'Pages deploy workflow', 'página publicada versus working tree'],
    checks: ['gate executa em checkout limpo sem publicar/alterar branch'],
  },
];

const reviewedStatuses = new Map([
  ['Taskbar e grupos de aplicativos|usa tokens de cores centralizados sem tons conflitantes', ['APROVADO', 'Inspeção local confirma taskbar escura com tokens; validação visual em navegador segue pendente.']],
  ['Taskbar e grupos de aplicativos|mantém alinhamento e hierarquia visual', ['APROVADO', 'CSS local define grupo à esquerda e bandeja à direita; viewport visual não foi automatizado.']],
  ['Persistência de settings.dark|reage imediatamente à alteração da preferência', ['APROVADO', 'App sincroniza settings.dark com html[data-theme] em efeito reativo.']],
  ['Paleta escura|define estados escuro e claro explicitamente', ['APROVADO', 'win10-theme.css define tokens escuros e overrides com data-theme=light.']],
  ['Chrome visual global|usa tokens de cores centralizados sem tons conflitantes', ['CONFIRMADO', 'O bundle estático atualmente servido em Pages não inclui a camada local win10-theme.css; correção local não publicada.']],
  ['CSS dos aplicativos|não deixa cores fixas ilegíveis', ['PROVÁVEL', 'A busca estática encontra superfícies literais claras em CSS de vários apps; falta classificar por contexto e verificar renderização.']],
  ['página publicada versus working tree|gate executa em checkout limpo sem publicar/alterar branch', ['CONFIRMADO', 'HTML publicado aponta para main-qg84-Gbp.js/main-yYHZ7apv.css; o bundle local contém alteração Win10 não presente nesses assets.']],
  ['typecheck|gate executa em checkout limpo sem publicar/alterar branch', ['APROVADO', 'npm run typecheck passou nesta auditoria.']],
  ['npm test|gate executa em checkout limpo sem publicar/alterar branch', ['APROVADO', 'Suíte completa executada com o teste de tema novo incluído.']],
  ['vite build|gate executa em checkout limpo sem publicar/alterar branch', ['APROVADO', 'npm run build passou; avisos de imports node:* e chunk RetroTick ainda requerem investigação.']],
  ['budget do chunk público|gate executa em checkout limpo sem publicar/alterar branch', ['APROVADO', 'Workflow existente define teto explícito para emulator-main; execução Actions remota não foi consultada.']],
]);

const lines = ['# Checklist de auditoria com exatamente 600 verificações', '', 'Status registra o que foi comprovado nesta rodada, não uma estimativa de defeitos. `CONFIRMADO` significa evidência concreta no código ou no recurso publicado; quando a correção é local, isso é anotado. `NÃO VERIFICADO` significa que a inspeção ou reprodução necessária ainda não foi feita. A matriz inclui verificações futuras como não verificadas, sem convertê-las em defeitos.', '', '| ID | Categoria | Verificação individual | Status | Evidência / próximo gate |', '|---|---|---|---|---|'];
let id = 0;
for (const category of categories) {
  if (category.subjects.length * category.checks.length !== category.count) throw new Error(`Contagem incorreta na categoria ${category.name}`);
  for (const subject of category.subjects) for (const check of category.checks) {
    id += 1;
    const evidence = reviewedStatuses.get(`${subject}|${check}`) ?? ['NÃO VERIFICADO', 'Exige inspeção/reprodução dedicada; não classificar como defeito sem evidência.'];
    const escape = (s) => s.replaceAll('|', '\\|');
    lines.push(`| AUD-${String(id).padStart(3, '0')} | ${escape(category.name)} | ${escape(subject)}: ${escape(check)} | ${evidence[0]} | ${escape(evidence[1])} |`);
  }
}
if (id !== 600) throw new Error(`Esperava 600 pontos, foram gerados ${id}`);
await mkdir(new URL('../docs/audit-600/', import.meta.url), { recursive: true });
await writeFile(new URL('../docs/audit-600/CHECKLIST-600.md', import.meta.url), `${lines.join('\n')}\n`, 'utf8');
console.log(`Generated ${id} verification points across ${categories.length} categories.`);
