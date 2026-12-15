export const commands = ['help', 'version', 'environment', 'inspect', 'creator', 'search', 'notes', 'clone', 'drafts', 'download', 'fetch', 'tasks', 'task', 'media', 'probe', 'accounts', 'service', 'capabilities', 'call', 'articles'];
const values = new Set(['limit', 'indices', 'list', 'record', 'output', 'quality', 'archive', 'timeout', 'id', 'action', 'period', 'from', 'to', 'keyword', 'platform', 'data-dir', 'file', 'input', 'account']);
const flags = new Set(['json', 'all', 'no-wait', 'force', 'include-unknown', 'include-downloaded', 'continue', 'refresh', 'help', 'guest']);
const platformAliases = new Map([['douyin','抖音'], ['wechat','视频号'], ['xiaohongshu','小红书'], ['bilibili','B站'], ['youtube','YouTube']]);
const common = ['json', 'timeout', 'data-dir', 'platform'];
export function checkVideoOptions(command, source, options) {
  const allowed = command === 'accounts' ? common : [...common, 'input', 'account', 'output', 'id', 'quality', 'force', 'no-wait', 'guest'];
  if (Object.keys(options).some(k => !allowed.includes(k))) throw Error('该命令不支持这些选项，请查看 help');
  for (const name of ['json','force','no-wait','guest']) {
    if (options[name] !== undefined && options[name] !== true) throw Error('开关选项无效');
  }
  if (options.timeout !== undefined && (!Number.isInteger(options.timeout) || options.timeout < 1 || options.timeout > 86400)) throw Error('超时时间无效');
  if (options.platform !== undefined) {
    const name = platformAliases.get(String(options.platform).toLowerCase()) || options.platform;
    if (![...platformAliases.values()].includes(name)) throw Error('不支持的平台，请查看 help');
    options.platform = name;
  }
  if (command === 'accounts') {
    if (source !== undefined) throw Error('查询账号时不接受链接');
    return;
  }
  if ([source, options.id, options.input].filter(v => v !== undefined).length !== 1 ||
      (source !== undefined && (typeof source !== 'string' || !source.trim() || source.length > 65536)) ||
      (options.input !== undefined && options.input !== '-')) throw Error('fetch 仅接受一段分享文案、--input - 或 --id 任务ID');
  if (options.guest && (options.id || options.account)) throw Error('--guest 不能与 --account 或 --id 同用');
  if (options.id && (options.quality || options.force)) throw Error('查询已有任务时不能改变画质或重新下载');
  for (const name of ['id','account']) {
    if (options[name] !== undefined && (typeof options[name] !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(options[name]))) throw Error('请提供有效的任务或账号 ID');
  }
  if (options.quality !== undefined && !['best','1080','720','480'].includes(options.quality)) throw Error('无效画质');
  if (options.output !== undefined && (typeof options.output !== 'string' || !options.output.trim() || options.output.includes('\0'))) throw Error('保存目录无效');
}
export function usage() {
  return { name: 'fengsha-cli', format: 'JSON', loginPolicy: '默认复用当前 Windows 用户在下载器中已保存的可用登录。无需指定账号或先执行 accounts。仅当用户明确要求不使用登录时，为支持的平台添加 --guest。', commands: {
    capabilities:'capabilities [操作名] 查看操作及具名参数',
    call:'call <操作名> [--input UTF-8参数.json 或 - 从stdin读取]',
    articles:'articles <文章链接> 或 articles --id 已保存文章ID [--output 导出父目录]；不带参数列出文章库',
    notes:'notes <关键词> --platform 平台 [--limit 50 --from YYYY-MM-DD --to YYYY-MM-DD --include-unknown]；或 notes --record ID --continue',
    clone:'clone --record 搜索记录ID --id 作品ID；克隆单篇为本地可编辑稿',
    drafts:'drafts [--id 克隆稿ID]；查看已保存二创稿与视频文字提取状态',
    search: 'search <关键词> --platform 视频号|抖音|小红书|B站|YouTube；或 search --record 搜索ID --continue（本机实例内有效）',
    inspect: 'inspect <分享链接或文案> [--limit 30]',
    creator: 'creator <视频或主页链接> [--limit 50] [--period 7|30|90|all|custom] [--from YYYY-MM-DD --to YYYY-MM-DD] [--keyword 文字]；或 creator --record ID --continue；B站旧清单补全：creator --record ID --refresh',
    download: 'download <链接> 或 --list 清单.json 或 --record ID [--indices 1,2 | --all] [--output 目录] [--quality best|1080|720|480] [--archive flat|author|collection] [--no-wait]',
    tasks: 'tasks [--id ID]', task: 'task --id ID --action pause|resume|retry|cancel',
    media: 'media [--id ID]', probe: 'probe --file 本地视频路径',
    accounts: 'accounts [--platform 抖音|视频号|小红书|B站|YouTube] 查看当前账号、登录记录和可用下载方式，不返回凭据',
    fetch: 'fetch <分享文案> 或 fetch --input -（标准输入 UTF-8 文本）或 fetch --id 任务ID [--account 当前账号ID | --guest] [--platform 平台] [--output 目录] [--quality best|1080|720|480] [--force] [--no-wait]。默认复用已有登录。--account 仅校验当前身份，--guest 仅用于 B站、小红书、YouTube 的公开单视频。仅在 ok 和 data.ready 均为 true 时使用 data.filePath、size、sha256',
    environment: 'environment',
    service: 'service 或 service stop（仅停止空闲后台实例）', version: 'version', help: 'help'
  }, common: { '--data-dir': '可选隔离资料目录，默认与桌面应用共享', '--timeout': '秒，默认 3600；超时不取消已经入队的下载', '--json': '默认就是 JSON；stdout 仅输出一个 JSON 对象' }, exitCodes: { 0: '完成', 1: '运行失败', 2: '参数或选择错误', 3: '等待超时，任务可能仍在运行', 4: '部分下载失败 / 清单读取未完成' } };
}
export function parseArgs(argv) {
  const options = {}, positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const [name, ...tail] = arg.slice(2).split('=');
    if (Object.hasOwn(options, name)) throw Error('同一选项只能提供一次');
    if (flags.has(name)) { if (tail.length) throw new Error(`参数 --${name} 不接受值`); options[name] = true; }
    else if (values.has(name)) {
      const value = tail.length ? tail.join('=') : argv[++i];
      if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`参数 --${name} 缺少值`);
      options[name] = value;
    } else throw new Error(`未知参数 --${name}`);
  }
  let command = positional.shift() || 'help';
  if (options.help) command = 'help';
  if (!commands.includes(command)) throw new Error(`未知命令 ${command}`);
  if (positional.length > 1 || (positional.length && !['inspect', 'creator', 'search', 'notes', 'download', 'fetch', 'service', 'capabilities', 'call', 'articles'].includes(command))) throw new Error('位置参数过多；请将分享文案和含空格路径放在引号中');
  for (const name of ['limit', 'timeout']) if (options[name] !== undefined) {
    const n = Number(options[name]); if (!Number.isInteger(n) || n < 1 || n > (name === 'limit' ? 100000 : 86400)) throw new Error(`--${name} 超出允许范围`); options[name] = n;
  }
  if (options.quality && !['best', '1080', '720', '480'].includes(options.quality)) throw new Error('无效画质');
  if (options.archive && !['flat', 'author', 'collection'].includes(options.archive)) throw new Error('无效归档规则');
  if (options.all && options.indices) throw new Error('--all 和 --indices 不能同时使用');
  if (options.refresh && (command !== 'creator' || !options.record || options.continue || positional[0])) throw new Error('--refresh 仅用于 creator --record，不能同时提供链接或 --continue');
  if (options.indices && !/^\d+(,\d+)*$/.test(options.indices)) throw new Error('--indices 使用从 1 开始的逗号分隔编号');
  if (command === 'download' && [positional[0], options.list, options.record].filter(Boolean).length !== 1) throw new Error('下载需提供且仅提供一个链接、--list 或 --record');
  if (command === 'inspect' && !positional[0] || command === 'creator' && !positional[0] && !options.record) throw new Error('请提供链接或已保存博主记录');
  if (command === 'search' && (options.record ? !options.continue || positional[0] || options.platform : !positional[0] || !['视频号', '抖音', '小红书', 'B站', 'YouTube'].includes(options.platform) || options.continue)) throw new Error('search 需要关键词和 --platform；继续读取使用 --record ID --continue');
  if (command === 'notes' && (options.record ? !options.continue || positional[0] || options.platform : !positional[0] || !['视频号','抖音','小红书','B站','YouTube'].includes(options.platform) || options.continue)) throw new Error('notes 需要关键词和 --platform；继续读取使用 --record ID --continue');
  if(command==='clone'&&(!options.record||!options.id))throw new Error('clone 需要 --record 搜索记录ID和 --id 作品ID');
  if (command === 'probe' && !options.file) throw new Error('probe 需要 --file');
  if (command === 'task' && (!options.id || !['pause', 'resume', 'retry', 'cancel'].includes(options.action))) throw new Error('task 需要 --id 与有效 --action');
  if (command === 'service' && positional[0] && positional[0] !== 'stop') throw new Error('service 仅支持 stop');
  if (command === 'call' && !positional[0]) throw Error('请指定操作名');
  if (options.input && !['call','fetch'].includes(command)) throw Error('--input 仅用于 call 或 fetch');
  if (options.guest && command !== 'fetch') throw Error('--guest 仅适用于 fetch 单视频下载');
  if (options.account && command !== 'fetch') throw Error('--account 仅用于 fetch');
  if (['accounts','fetch'].includes(command)) checkVideoOptions(command, positional[0], options);
  if (command === 'articles' && ((options.id && positional[0]) || (options.output && !options.id && !positional[0]))) throw Error('导出时请选择一个链接或文章 ID');
  return { command, source: positional[0], options };
}
export function selectItems(items, options) {
  if (!Array.isArray(items) || !items.length) throw Object.assign(new Error('清单没有可下载视频'), { code: 'EMPTY_LIST', exitCode: 2 });
  if (options.indices) {
    const indices = [...new Set(options.indices.split(',').map(Number))];
    if (indices.some(i => i < 1 || i > items.length)) throw Object.assign(new Error('选中编号超出清单范围'), { code: 'INVALID_SELECTION', exitCode: 2 });
    return indices.map(i => items[i - 1]);
  }
  if (items.length > 1 && !options.all) throw Object.assign(new Error('清单包含多个视频，请用 --indices 指定编号或 --all 明确选择全部'), { code: 'SELECTION_REQUIRED', exitCode: 2, details: { count: items.length } });
  return items;
}
