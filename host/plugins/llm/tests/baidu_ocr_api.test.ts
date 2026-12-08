import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearBaiduTokenCacheForTests,
  convertBaiduParseResultToPaddleJson,
  extractBaiduFiguresFromParseResult,
  fetchBaiduAccessToken,
  isBaiduPaddleOcrVlConfig,
  recognizeBaiduPaddlePage,
  recognizeBaiduPaddlePageWithFigures,
} from '../src/baidu_ocr_api.ts';
import { parsePaddleJsonResponse } from '../../llm-providers/src/ocr/paddle.ts';
import { effectiveApiProtocolForConfig } from '../src/protocol.ts';

describe('Baidu PaddleOCR-VL API client', () => {
  beforeEach(() => {
    clearBaiduTokenCacheForTests();
  });

  it('detects baidu_ocr providerType and baidu_paddleocr_vl protocol', () => {
    const cfg = {
      providerType: 'baidu_ocr',
      apiProtocol: null,
      baseUrl: 'https://aip.baidubce.com/rest/2.0/brain/online/v2/paddle-vl-parser/task',
      modelAdapter: 'general',
      supportsOpenaiResponses: false,
      model: 'PaddleOCR-VL-1.6',
    };
    expect(effectiveApiProtocolForConfig(cfg)).toBe('baidu_paddleocr_vl');
    expect(isBaiduPaddleOcrVlConfig(cfg)).toBe(true);
  });

  it('fetches and caches OAuth2 access_token', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      access_token: 'tok-123',
      expires_in: 2592000,
    }), { status: 200 }));

    const t1 = await fetchBaiduAccessToken(fetcher as typeof fetch, 'ak-1', 'sk-1');
    const t2 = await fetchBaiduAccessToken(fetcher as typeof fetch, 'ak-1', 'sk-1');
    expect(t1).toBe('tok-123');
    expect(t2).toBe('tok-123');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const calledUrl = fetcher.mock.calls[0]?.[0];
    expect(String(calledUrl)).toContain('grant_type=client_credentials');
    expect(String(calledUrl)).toContain('client_id=ak-1');
    expect(String(calledUrl)).toContain('client_secret=sk-1');
  });

  it('submits task, polls until success, and converts parse_result_url to Paddle JSON', async () => {
    let queryCount = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/oauth/2.0/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-abc', expires_in: 3600 }), { status: 200 });
      }
      if (url.includes('/paddle-vl-parser/task/query')) {
        queryCount++;
        if (queryCount === 1) {
          return new Response(JSON.stringify({ error_code: 0, result: { task_id: 'task-1', status: 'running' } }), { status: 200 });
        }
        return new Response(JSON.stringify({
          error_code: 0,
          result: {
            task_id: 'task-1',
            status: 'success',
            markdown_url: 'https://bos.example.com/result.md',
            parse_result_url: 'https://bos.example.com/result.json',
          },
        }), { status: 200 });
      }
      if (url.includes('/paddle-vl-parser/task')) {
        return new Response(JSON.stringify({ error_code: 0, result: { task_id: 'task-1' } }), { status: 200 });
      }
      if (url === 'https://bos.example.com/result.json') {
        return new Response(JSON.stringify({
          pages: [{
            page_num: 0,
            text: '第1题 求解 x+1=2',
            meta: { page_width: 1000, page_height: 2000 },
            layouts: [
              { layout_id: 'l-1', type: 'text', text: '第1题 求解 x+1=2', position: [100, 200, 300, 100] },
              { layout_id: 'l-2', type: 'table', text: '', position: [100, 400, 500, 300] },
            ],
            tables: [
              { layout_id: 'l-2', markdown: '| A | B |\n| --- | --- |\n| 1 | 2 |' },
            ],
          }],
        }), { status: 200 });
      }
      if (url === 'https://bos.example.com/result.md') {
        return new Response('# Markdown Output\n\n第1题 求解 x+1=2', { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });

    const paddleJson = await recognizeBaiduPaddlePage(
      fetcher as typeof fetch,
      {
        baseUrl: 'https://aip.baidubce.com/rest/2.0/brain/online/v2/paddle-vl-parser/task',
        headers: { 'X-Baidu-Secret-Key': 'secret-xyz' },
      },
      'client-xyz',
      'data:image/png;base64,iVBORw0KGgo=',
      'rich_layout_recognition',
      { pollIntervalMs: 1, maxWaitMs: 5000 },
    );

    const parsed = parsePaddleJsonResponse(paddleJson, 1000, 2000);
    expect(parsed.regions).toHaveLength(2);
    expect(parsed.regions[0]!.text).toBe('第1题 求解 x+1=2');
    expect(parsed.regions[0]!.bbox_normalized).toEqual([0.1, 0.1, 0.3, 0.05]);
    expect(parsed.regions[1]!.label).toBe('table');
    expect(parsed.regions[1]!.text).toContain('| A | B |');

    const markdown = await recognizeBaiduPaddlePage(
      fetcher as typeof fetch,
      {
        baseUrl: 'https://aip.baidubce.com/rest/2.0/brain/online/v2/paddle-vl-parser/task',
        headers: { 'X-Baidu-Secret-Key': 'secret-xyz' },
      },
      'client-xyz',
      'data:image/png;base64,iVBORw0KGgo=',
      'text_recognition',
      { pollIntervalMs: 1, maxWaitMs: 5000 },
    );
    expect(markdown).toBe('# Markdown Output\n\n第1题 求解 x+1=2');
  });

  it('converts empty parse result gracefully', () => {
    const json = convertBaiduParseResultToPaddleJson({ pages: [] });
    expect(JSON.parse(json)).toEqual({ blocks: [], markdown: '' });
  });

  it('extracts normalized [x1, y1, x2, y2] figure bboxes from images and layouts', () => {
    const figures = extractBaiduFiguresFromParseResult({
      pages: [{
        meta: { page_width: 1000, page_height: 2000 },
        images: [
          { layout_id: 'img-1', position: [100, 200, 300, 400], image_description: '立体几何图' },
        ],
        layouts: [
          { layout_id: 'txt-1', type: 'text', text: '【解析】如图建立空间直角坐标系' },
          { layout_id: 'img-1', type: 'image', position: [100, 200, 300, 400] },
          { layout_id: 'chart-1', type: 'chart', position: [500, 1000, 200, 500] },
        ],
      }],
    });
    expect(figures).toEqual([
      { bbox: [0.1, 0.1, 0.4, 0.3], type: 'image', description: '立体几何图', context_before: '【解析】如图建立空间直角坐标系' },
      { bbox: [0.5, 0.5, 0.7, 0.75], type: 'chart', context_before: '【解析】如图建立空间直角坐标系' },
    ]);
    expect(typeof recognizeBaiduPaddlePageWithFigures).toBe('function');
  });
});
