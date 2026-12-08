import type { ApiConfig } from '../api.ts';
import { AppError } from '../../../platform/errors/api.ts';
import { effectiveApiProtocolForConfig } from './protocol.ts';

export const BAIDU_OCR_DEFAULT_TASK_URL =
  'https://aip.baidubce.com/rest/2.0/brain/online/v2/paddle-vl-parser/task';
export const BAIDU_OAUTH_TOKEN_URL = 'https://aip.baidubce.com/oauth/2.0/token';
export const BAIDU_SECRET_KEY_HEADER = 'X-Baidu-Secret-Key';

const DEFAULT_POLL_INTERVAL_MS = 3_000;
const DEFAULT_MAX_WAIT_MS = 180_000;

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const tokenCache = new Map<string, CachedToken>();

export function clearBaiduTokenCacheForTests(): void {
  tokenCache.clear();
}

export function isBaiduPaddleOcrVlConfig(
  config: Pick<ApiConfig, 'providerType' | 'apiProtocol' | 'baseUrl' | 'modelAdapter' | 'supportsOpenaiResponses'> & { model?: string },
): boolean {
  if ((config.providerType ?? '').trim().toLowerCase() === 'baidu_ocr') return true;
  return effectiveApiProtocolForConfig({ ...config, model: config.model ?? '' }) === 'baidu_paddleocr_vl';
}

export function extractBaiduCredentials(
  apiKey: string,
  headers?: Readonly<Record<string, string>> | null,
): { clientId: string; secretKey: string } {
  const clientId = apiKey.trim();
  let secretKey = '';
  if (headers) {
    for (const [name, value] of Object.entries(headers)) {
      const lower = name.trim().toLowerCase();
      if (lower === 'x-baidu-secret-key' || lower === 'secret_key' || lower === 'secretkey') {
        secretKey = value.trim();
        break;
      }
    }
  }
  if (!clientId) {
    throw AppError.configuration('百度 PaddleOCR-VL 缺少 API Key (client_id)');
  }
  if (!secretKey) {
    throw AppError.configuration('百度 PaddleOCR-VL 缺少 Secret Key (client_secret)');
  }
  return { clientId, secretKey };
}

export function resolveBaiduTaskUrl(baseUrl?: string | null): string {
  const trimmed = (baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return BAIDU_OCR_DEFAULT_TASK_URL;
  if (trimmed.endsWith('/task/query')) return trimmed.slice(0, -'/query'.length);
  if (trimmed.endsWith('/task')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname === '' || parsed.pathname === '/') {
      parsed.pathname = '/rest/2.0/brain/online/v2/paddle-vl-parser/task';
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

export function resolveBaiduOauthUrl(baseUrl?: string | null): string {
  const trimmed = (baseUrl ?? '').trim();
  if (!trimmed) return BAIDU_OAUTH_TOKEN_URL;
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.toLowerCase() === 'aip.baidubce.com') {
      return BAIDU_OAUTH_TOKEN_URL;
    }
    return `${parsed.origin}/oauth/2.0/token`;
  } catch {
    return BAIDU_OAUTH_TOKEN_URL;
  }
}

export async function fetchBaiduAccessToken(
  fetcher: typeof fetch,
  clientId: string,
  secretKey: string,
  baseUrl?: string | null,
  signal?: AbortSignal,
): Promise<string> {
  const oauthUrl = resolveBaiduOauthUrl(baseUrl);
  const cacheKey = `${oauthUrl}::${clientId}::${secretKey}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.accessToken;
  }

  const url = new URL(oauthUrl);
  url.searchParams.set('grant_type', 'client_credentials');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('client_secret', secretKey);

  const response = await fetcher(url.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(''),
    signal,
  });

  const payload = (await response.json().catch(() => null)) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  } | null;

  if (!response.ok || payload?.error || !payload?.access_token) {
    const detail = payload?.error_description || payload?.error || `HTTP ${response.status}`;
    throw Object.assign(
      AppError.llm(`百度 OAuth2 鉴权失败: ${detail}`),
      { details: { status: response.status || 401 } },
    );
  }

  const ttlMs = (typeof payload.expires_in === 'number' && payload.expires_in > 0 ? payload.expires_in : 2_592_000) * 1000;
  tokenCache.set(cacheKey, {
    accessToken: payload.access_token,
    expiresAt: Date.now() + ttlMs,
  });
  return payload.access_token;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('OCR cancelled'));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('OCR cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseDataUrl(dataUrl: string): { base64: string; fileName: string } {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(dataUrl);
  if (!match) {
    throw AppError.validation('百度 PaddleOCR-VL 需要 base64 data URL 格式的文件或图片');
  }
  const mime = match[1]!.toLowerCase();
  const base64 = match[2]!;
  const ext = mime === 'application/pdf' ? 'pdf'
    : mime.includes('jpeg') || mime.includes('jpg') ? 'jpg'
    : mime.includes('webp') ? 'webp'
    : mime.includes('bmp') ? 'bmp'
    : mime.includes('gif') ? 'gif'
    : 'png';
  return { base64, fileName: `page.${ext}` };
}

interface BaiduTaskSubmitResponse {
  error_code?: number | string;
  error_msg?: string;
  result?: { task_id?: string } | null;
}

interface BaiduTaskQueryResponse {
  error_code?: number | string;
  error_msg?: string;
  result?: {
    task_id?: string;
    status?: string;
    task_error?: string | null;
    markdown_url?: string;
    parse_result_url?: string;
  } | null;
}

interface BaiduParseResultJson {
  file_name?: string;
  pages?: Array<{
    page_num?: number;
    text?: string;
    layouts?: Array<{
      layout_id?: string;
      text?: string;
      position?: number[];
      type?: string;
    }>;
    tables?: Array<{
      layout_id?: string;
      markdown?: string;
      position?: number[];
    }>;
    images?: Array<{
      layout_id?: string;
      position?: number[];
      data_url?: string;
      image_description?: string;
    }>;
    meta?: {
      page_width?: number;
      page_height?: number;
    };
  }>;
}

export interface BaiduExtractedFigure {
  bbox: [number, number, number, number];
  type: string;
  description?: string;
  context_before?: string;
}

export interface BaiduPageRichResult {
  text: string;
  figures: BaiduExtractedFigure[];
}

export interface BaiduDocumentPageRichResult {
  /** 1-based page number within the submitted document. */
  pageNumber: number;
  text: string;
  figures: BaiduExtractedFigure[];
}

function isBaiduErrorCode(code: number | string | undefined): boolean {
  return code !== undefined && code !== 0 && code !== '0';
}

export function convertBaiduParseResultToPaddleJson(parseResult: BaiduParseResultJson): string {
  const pages = Array.isArray(parseResult.pages) ? parseResult.pages : [];
  const blocks: Array<{ type: string; content: string; bbox?: number[] }> = [];
  const markdownParts: string[] = [];

  for (const page of pages) {
    if (typeof page.text === 'string' && page.text.trim()) {
      markdownParts.push(page.text.trim());
    }
    const pageWidth = typeof page.meta?.page_width === 'number' && page.meta.page_width > 0
      ? page.meta.page_width
      : null;
    const pageHeight = typeof page.meta?.page_height === 'number' && page.meta.page_height > 0
      ? page.meta.page_height
      : null;

    const tableMap = new Map<string, string>();
    for (const table of page.tables ?? []) {
      if (table.layout_id && typeof table.markdown === 'string') {
        tableMap.set(table.layout_id, table.markdown);
      }
    }

    for (const layout of page.layouts ?? []) {
      const type = (layout.type ?? 'text').trim() || 'text';
      let content = typeof layout.text === 'string' ? layout.text : '';
      if (type === 'table' && layout.layout_id && tableMap.has(layout.layout_id)) {
        content = tableMap.get(layout.layout_id)!;
      }
      const pos = Array.isArray(layout.position) && layout.position.length >= 4
        ? layout.position.slice(0, 4).map(Number)
        : undefined;
      let bbox: number[] | undefined;
      if (pos && pos.every((n) => Number.isFinite(n))) {
        const [x, y, w, h] = pos as [number, number, number, number];
        if (pageWidth && pageHeight && x >= 0 && y >= 0 && w > 0 && h > 0) {
          bbox = [
            Math.max(0, Math.min(1, x / pageWidth)),
            Math.max(0, Math.min(1, y / pageHeight)),
            Math.max(0, Math.min(1, w / pageWidth)),
            Math.max(0, Math.min(1, h / pageHeight)),
          ];
        } else {
          bbox = pos;
        }
      }
      blocks.push(bbox ? { type, content, bbox } : { type, content });
    }
  }

  return JSON.stringify({
    blocks,
    markdown: markdownParts.join('\n\n'),
  });
}

type BaiduParsePage = NonNullable<BaiduParseResultJson['pages']>[number];

export function extractBaiduFiguresFromPage(page: BaiduParsePage): BaiduExtractedFigure[] {
  const figures: BaiduExtractedFigure[] = [];
  const seenKeys = new Set<string>();
  const clamp01 = (v: number): number => Math.round(Math.max(0, Math.min(1, v)) * 10_000) / 10_000;

  const pushPosition = (
    pos: number[] | undefined,
    pageWidth: number | null,
    pageHeight: number | null,
    type: string,
    description?: string,
    contextBefore?: string,
  ): void => {
    if (!Array.isArray(pos) || pos.length < 4 || !pageWidth || !pageHeight) return;
    const nums = pos.slice(0, 4).map(Number);
    if (nums.some((n) => !Number.isFinite(n))) return;
    const [x, y, w, h] = nums as [number, number, number, number];
    if (w <= 0 || h <= 0) return;
    const x1 = clamp01(x / pageWidth);
    const y1 = clamp01(y / pageHeight);
    const x2 = clamp01((x + w) / pageWidth);
    const y2 = clamp01((y + h) / pageHeight);
    if (x1 >= x2 || y1 >= y2) return;
    const dedupeKey = `${x1},${y1},${x2},${y2}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    figures.push({
      bbox: [x1, y1, x2, y2],
      type,
      ...(description ? { description } : {}),
      ...(contextBefore ? { context_before: contextBefore } : {}),
    });
  };

  const pageWidth = typeof page.meta?.page_width === 'number' && page.meta.page_width > 0
    ? page.meta.page_width
    : null;
  const pageHeight = typeof page.meta?.page_height === 'number' && page.meta.page_height > 0
    ? page.meta.page_height
    : null;

  const imageMetaByLayoutId = new Map<string, { description?: string }>();
  for (const img of page.images ?? []) {
    if (img.layout_id) {
      imageMetaByLayoutId.set(img.layout_id, { description: img.image_description });
    }
  }

  let lastText = '';
  for (const layout of page.layouts ?? []) {
    const t = (layout.type ?? '').trim().toLowerCase();
    if (t === 'image' || t === 'chart') {
      const meta = layout.layout_id ? imageMetaByLayoutId.get(layout.layout_id) : undefined;
      pushPosition(layout.position, pageWidth, pageHeight, t, meta?.description, lastText || undefined);
    } else if (typeof layout.text === 'string' && layout.text.trim()) {
      const clean = layout.text.trim().replace(/\s+/g, ' ');
      lastText = clean.slice(-80);
    }
  }

  for (const img of page.images ?? []) {
    pushPosition(img.position, pageWidth, pageHeight, 'image', img.image_description);
  }
  return figures;
}

export function extractBaiduFiguresFromParseResult(parseResult: BaiduParseResultJson): BaiduExtractedFigure[] {
  const figures: BaiduExtractedFigure[] = [];
  for (const page of parseResult.pages ?? []) {
    figures.push(...extractBaiduFiguresFromPage(page));
  }
  return figures;
}

function extractBaiduPageText(page: BaiduParsePage): string {
  if (typeof page.text === 'string' && page.text.trim()) {
    return page.text.trim();
  }
  const tableMap = new Map<string, string>();
  for (const table of page.tables ?? []) {
    if (table.layout_id && typeof table.markdown === 'string' && table.markdown.trim()) {
      tableMap.set(table.layout_id, table.markdown.trim());
    }
  }
  const parts: string[] = [];
  for (const layout of page.layouts ?? []) {
    const t = (layout.type ?? '').trim().toLowerCase();
    if (t === 'table' && layout.layout_id && tableMap.has(layout.layout_id)) {
      parts.push(tableMap.get(layout.layout_id)!);
    } else if (typeof layout.text === 'string' && layout.text.trim()) {
      parts.push(layout.text.trim());
    }
  }
  return parts.join('\n').trim();
}

export function extractBaiduDocumentPagesFromParseResult(
  parseResult: BaiduParseResultJson,
): BaiduDocumentPageRichResult[] {
  const pages = Array.isArray(parseResult.pages) ? parseResult.pages : [];
  const zeroBased = pages.some((p) => p.page_num === 0);
  return pages.map((page, index) => {
    const rawNum = page.page_num;
    const pageNumber = typeof rawNum === 'number' && Number.isInteger(rawNum) && rawNum >= 0
      ? (zeroBased ? rawNum + 1 : rawNum)
      : index + 1;
    return {
      pageNumber,
      text: extractBaiduPageText(page),
      figures: extractBaiduFiguresFromPage(page),
    };
  });
}

export interface BaiduOcrCallOptions {
  signal?: AbortSignal;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  fileName?: string;
  onPoll?: (status: string, elapsedMs: number) => void;
}

async function submitAndPollBaiduTask(
  fetcher: typeof fetch,
  config: { baseUrl?: string | null; headers?: Record<string, string> | null; extraBody?: Record<string, unknown> | null },
  apiKey: string,
  dataUrl: string,
  options: BaiduOcrCallOptions = {},
): Promise<{ markdownUrl?: string; parseResultUrl?: string }> {
  const { clientId, secretKey } = extractBaiduCredentials(apiKey, config.headers);
  const parsed = parseDataUrl(dataUrl);
  const base64 = parsed.base64;
  const fileName = options.fileName?.trim() || parsed.fileName;
  const taskUrl = resolveBaiduTaskUrl(config.baseUrl);
  const accessToken = await fetchBaiduAccessToken(
    fetcher,
    clientId,
    secretKey,
    config.baseUrl,
    options.signal,
  );

  // 1. Submit async parsing task
  const submitParams = new URLSearchParams();
  submitParams.set('file_data', base64);
  submitParams.set('file_name', fileName);
  if (config.extraBody && typeof config.extraBody === 'object') {
    for (const [k, v] of Object.entries(config.extraBody)) {
      if (k !== 'file_data' && k !== 'file_url' && k !== 'file_name' && v !== undefined && v !== null) {
        submitParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
      }
    }
  }

  const submitUrl = new URL(taskUrl);
  submitUrl.searchParams.set('access_token', accessToken);
  const encodedBody = submitParams.toString();
  const submitResp = await fetcher(submitUrl.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: encodedBody,
    signal: options.signal,
  });

  const submitRawText = await submitResp.text().catch(() => '');
  let submitJson: BaiduTaskSubmitResponse | null = null;
  try {
    submitJson = submitRawText ? (JSON.parse(submitRawText) as BaiduTaskSubmitResponse) : null;
  } catch {
    submitJson = null;
  }
  if (!submitResp.ok || isBaiduErrorCode(submitJson?.error_code) || !submitJson?.result?.task_id) {
    const codePart = submitJson?.error_code !== undefined ? `[${submitJson.error_code}] ` : '';
    const snippet = submitRawText.trim().slice(0, 200);
    const reqId = submitResp.headers?.get?.('x-bce-request-id') ?? submitResp.headers?.get?.('x-request-id') ?? '';
    const bodyMb = (encodedBody.length / (1024 * 1024)).toFixed(2);
    const metaPart = `(${fileName}, body=${bodyMb}MiB${reqId ? `, reqId=${reqId}` : ''})`;
    const detail = submitJson?.error_msg
      ? `${codePart}${submitJson.error_msg} ${metaPart}`
      : `HTTP ${submitResp.status} ${metaPart}${snippet ? `: ${snippet}` : ''}`;
    throw Object.assign(
      AppError.llm(`百度 PaddleOCR-VL 提交任务失败: ${detail}`),
      {
        details: {
          status: submitResp.status,
          error_code: submitJson?.error_code ?? null,
          file_name: fileName,
          body_bytes: encodedBody.length,
          ...(reqId ? { request_id: reqId } : {}),
        },
      },
    );
  }

  const taskId = submitJson.result.task_id;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const startedAt = Date.now();
  const deadline = startedAt + maxWaitMs;

  // 2. Poll task/query until success/failed
  const queryUrl = new URL(`${taskUrl}/query`);
  queryUrl.searchParams.set('access_token', accessToken);

  while (true) {
    await sleepWithAbort(pollIntervalMs, options.signal);
    if (Date.now() > deadline) {
      throw AppError.llm(`百度 PaddleOCR-VL 任务轮询超时 (${Math.round(maxWaitMs / 1000)}s)`);
    }

    const queryParams = new URLSearchParams();
    queryParams.set('task_id', taskId);
    const queryResp = await fetcher(queryUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: queryParams.toString(),
      signal: options.signal,
    });

    const queryRawText = await queryResp.text().catch(() => '');
    let queryJson: BaiduTaskQueryResponse | null = null;
    try {
      queryJson = queryRawText ? (JSON.parse(queryRawText) as BaiduTaskQueryResponse) : null;
    } catch {
      queryJson = null;
    }
    if (!queryResp.ok || isBaiduErrorCode(queryJson?.error_code)) {
      const codePart = queryJson?.error_code !== undefined ? `[${queryJson.error_code}] ` : '';
      const snippet = queryRawText.trim().slice(0, 200);
      const detail = queryJson?.error_msg
        ? `${codePart}${queryJson.error_msg}`
        : `HTTP ${queryResp.status}${snippet ? `: ${snippet}` : ''}`;
      throw Object.assign(
        AppError.llm(`百度 PaddleOCR-VL 查询任务失败: ${detail}`),
        { details: { status: queryResp.status, error_code: queryJson?.error_code ?? null } },
      );
    }

    const status = queryJson?.result?.status;
    options.onPoll?.(status ?? 'pending', Date.now() - startedAt);
    if (status === 'failed') {
      throw AppError.llm(`百度 PaddleOCR-VL 解析失败: ${queryJson?.result?.task_error || '任务执行失败'}`);
    }
    if (status === 'success') {
      return {
        markdownUrl: queryJson?.result?.markdown_url,
        parseResultUrl: queryJson?.result?.parse_result_url,
      };
    }
  }
}

export async function recognizeBaiduPaddlePage(
  fetcher: typeof fetch,
  config: { baseUrl?: string | null; headers?: Record<string, string> | null; extraBody?: Record<string, unknown> | null },
  apiKey: string,
  dataUrl: string,
  purpose: 'text_recognition' | 'rich_layout_recognition',
  options: BaiduOcrCallOptions = {},
): Promise<string> {
  const { markdownUrl, parseResultUrl } = await submitAndPollBaiduTask(fetcher, config, apiKey, dataUrl, options);

  if (purpose === 'text_recognition' && markdownUrl) {
    const mdResp = await fetcher(markdownUrl, { method: 'GET', signal: options.signal });
    if (mdResp.ok) {
      const mdText = await mdResp.text();
      if (mdText.trim()) return mdText;
    }
  }

  if (parseResultUrl) {
    const jsonResp = await fetcher(parseResultUrl, { method: 'GET', signal: options.signal });
    if (!jsonResp.ok) {
      throw AppError.llm(`百度 PaddleOCR-VL 下载解析结果失败: HTTP ${jsonResp.status}`);
    }
    const parseResult = (await jsonResp.json()) as BaiduParseResultJson;
    if (purpose === 'rich_layout_recognition') {
      return convertBaiduParseResultToPaddleJson(parseResult);
    }
    const text = (parseResult.pages ?? [])
      .map((p) => (typeof p.text === 'string' ? p.text.trim() : ''))
      .filter(Boolean)
      .join('\n\n');
    if (text) return text;
  }

  throw AppError.llm('百度 PaddleOCR-VL 任务成功但未返回有效解析结果');
}

export async function recognizeBaiduPaddlePageWithFigures(
  fetcher: typeof fetch,
  config: { baseUrl?: string | null; headers?: Record<string, string> | null; extraBody?: Record<string, unknown> | null },
  apiKey: string,
  dataUrl: string,
  options: BaiduOcrCallOptions = {},
): Promise<BaiduPageRichResult> {
  const { markdownUrl, parseResultUrl } = await submitAndPollBaiduTask(fetcher, config, apiKey, dataUrl, options);

  let markdownText = '';
  if (markdownUrl) {
    const mdResp = await fetcher(markdownUrl, { method: 'GET', signal: options.signal }).catch(() => null);
    if (mdResp?.ok) {
      markdownText = (await mdResp.text()).trim();
    }
  }

  let figures: BaiduExtractedFigure[] = [];
  let jsonPagesText = '';
  if (parseResultUrl) {
    const jsonResp = await fetcher(parseResultUrl, { method: 'GET', signal: options.signal });
    if (!jsonResp.ok) {
      throw AppError.llm(`百度 PaddleOCR-VL 下载解析结果失败: HTTP ${jsonResp.status}`);
    }
    const parseResult = (await jsonResp.json()) as BaiduParseResultJson;
    figures = extractBaiduFiguresFromParseResult(parseResult);
    jsonPagesText = (parseResult.pages ?? [])
      .map((p) => (typeof p.text === 'string' ? p.text.trim() : ''))
      .filter(Boolean)
      .join('\n\n');
  }

  const text = markdownText || jsonPagesText;
  if (!text && figures.length === 0) {
    throw AppError.llm('百度 PaddleOCR-VL 任务成功但未返回有效解析结果');
  }
  return { text, figures };
}

const DEFAULT_DOCUMENT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_DOCUMENT_MAX_WAIT_MS = 600_000;

export async function recognizeBaiduPaddleDocumentWithFigures(
  fetcher: typeof fetch,
  config: { baseUrl?: string | null; headers?: Record<string, string> | null; extraBody?: Record<string, unknown> | null },
  apiKey: string,
  dataUrl: string,
  options: BaiduOcrCallOptions = {},
): Promise<BaiduDocumentPageRichResult[]> {
  const { parseResultUrl } = await submitAndPollBaiduTask(fetcher, config, apiKey, dataUrl, {
    ...options,
    pollIntervalMs: options.pollIntervalMs ?? DEFAULT_DOCUMENT_POLL_INTERVAL_MS,
    maxWaitMs: options.maxWaitMs ?? DEFAULT_DOCUMENT_MAX_WAIT_MS,
  });

  if (!parseResultUrl) {
    throw AppError.llm('百度 PaddleOCR-VL 文档解析成功但未返回 parse_result_url');
  }

  const jsonResp = await fetcher(parseResultUrl, { method: 'GET', signal: options.signal });
  if (!jsonResp.ok) {
    throw AppError.llm(`百度 PaddleOCR-VL 下载文档解析结果失败: HTTP ${jsonResp.status}`);
  }
  const parseResult = (await jsonResp.json()) as BaiduParseResultJson;
  const pages = extractBaiduDocumentPagesFromParseResult(parseResult);
  if (pages.length === 0) {
    throw AppError.llm('百度 PaddleOCR-VL 文档解析成功但返回页列表为空');
  }
  return pages;
}
