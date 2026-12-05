// Public business operations. The service and CLI validate the same named arguments.
const definitions = {
  'articles-list': '', 'articles-get': 'id', 'articles-export': 'url output:path?', 'articles-path': 'id output:path?',
  'articles-start': 'request:object', 'articles-identify-author': 'request:object',
  'articles-more': 'recordId', 'articles-collect': 'recordId ids:strings', 'articles-cancel': 'recordId',
  'articles-show': '', 'articles-authorize': '',
  'creator-identify': 'text', 'creator-page': 'id filters:object reset:boolean? extend:boolean?',
  'creator-last': '', 'creator-recover': 'id', 'creator-refresh': 'id', 'creator-cancel': '', 'creator-clear-history': '',
  'user-search': 'platform keyword', 'user-search-last': '', 'user-search-more': 'id', 'user-search-cancel': '', 'user-search-show': '',
  'comments-start': 'recordId itemId limit:number?', 'comments-more': 'id limit:number?', 'comments-last': '',
  'comments-history': '', 'comments-select': 'id', 'comments-cancel': '', 'comments-show': '', 'comments-export': 'id',
  'contact-prepare': 'collectionId userId accountId text commentId?', 'contact-send': 'id',
  'contact-batch-preview': 'collectionId userIds:strings accountId text interval:number', 'contact-batch-send': 'id',
  'contact-batch-last': '', 'contact-cancel': '',
  'content-search': 'platform keyword options:object?', 'content-more': 'id', 'content-last': '', 'content-show': '',
  'content-action': 'id command', 'content-cancel': 'id?', 'content-clone': 'recordId itemId options:object?',
  'content-drafts': '', 'content-draft-last': '', 'content-draft-get': 'id', 'content-draft-save': 'id value:object',
  'content-assets-add': 'id files:files', 'content-image-edit': 'id assetId prompt options:object?',
  'content-transcript-resume': 'id', 'content-transcript-start': 'id', 'content-use-collected': 'id',
  'content-remix': 'id prompt options:object?', 'content-auto-remix': 'id prompt?',
  'content-voice-review': 'id', 'content-voice-approve': 'id hash', 'content-voice-generate': 'id',
  'content-video-frames': 'id', 'content-render-video': 'id', 'content-video-preview': 'id', 'content-export': 'id',
  'content-publish-open': 'id platform accountId mode', 'content-publish-fill': 'id accountId', 'content-publish-submit': 'id accountId',
  'voice-config': '', 'voice-save': 'value:object', 'voice-clone': 'file:path speaker text', 'voice-status': 'speaker', 'voice-preview': 'text',
  'video-start': 'request:object', 'video-list': '', 'video-get': 'id', 'video-open-draft': 'id', 'video-action': 'id action options:object?',
  'transcription-choose': 'file:path', 'transcription-list': '', 'transcription-folders': '', 'transcription-folder': 'action options:object?',
  'transcription-start': 'request:object', 'transcription-get': 'id', 'transcription-draft': 'id draft:object',
  'transcription-search': 'query all:boolean?', 'transcription-source': 'id', 'transcription-action': 'id action options:object?',
  'transcription-archive': 'id draft:object?', 'transcription-unarchive': 'id',
  'transcription-export': 'id format output:path language? variant?',
  'settings-get': '', 'settings-save': 'value:object', 'ai-config': '', 'ai-models': 'kind', 'ai-test': '', 'ai-save': 'kind value:object',
  'account-add': 'platform name', 'account-action': 'id action', 'login': 'id', 'account-import': 'id', 'external-login': 'id',
  'external-browser-status': '', 'external-browser-mode': 'mode', 'complete-account': 'id',
  'collector-connection-status': '', 'collector-test': '', 'guide': 'id', 'media-tags': 'id tags', 'media-relocate': 'id file:path', 'remove-records': 'kind ids:strings'
};

export const operations = Object.fromEntries(Object.entries(definitions).map(([name, spec]) => [name,
  spec.split(' ').filter(Boolean).map(field => {
    const [key, type = 'string'] = field.replace(/\?$/, '').split(':');
    return { name: key, type, required: !field.endsWith('?') };
  })
]));

const checks = {
  string: v => typeof v === 'string', path: v => typeof v === 'string' && !!v.trim(),
  number: Number.isFinite, boolean: v => typeof v === 'boolean',
  object: v => v !== null && typeof v === 'object' && !Array.isArray(v),
  strings: v => Array.isArray(v) && v.every(s => typeof s === 'string'),
  files: v => Array.isArray(v) && v.length > 0 && v.every(s => typeof s === 'string' && s.trim())
};
export function operationArgs(name, input = {}) {
  const invalid = message => Object.assign(new Error(message), { code: 'INVALID_ARGUMENT', exitCode: 2 });
  if (!Object.hasOwn(operations, name)) throw invalid('未知操作。请查询 capabilities');
  const fields = operations[name];
  if (!checks.object(input) || Object.keys(input).some(k => !fields.some(f => f.name === k))) throw invalid('请按 capabilities 提供具名 JSON 参数');
  return fields.map(f => {
    if (!Object.hasOwn(input, f.name) && !f.required) return undefined;
    if (!Object.hasOwn(input, f.name) || !checks[f.type](input[f.name])) throw invalid('参数 ' + f.name + ' 需要 ' + f.type);
    return input[f.name];
  });
}
