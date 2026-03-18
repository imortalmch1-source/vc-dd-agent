import express from 'express';
import multer from 'multer';
import { fileURLToPath } from 'url';
import { dirname, join, extname } from 'path';
import { readdir, readFile, stat } from 'fs/promises';
import Anthropic from '@anthropic-ai/sdk';
import XLSX from 'xlsx';
import { AGENTS, PHASES, parseCritiqueScore, parseCritiqueAgentScores } from './agents.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

// 파일 업로드 (메모리 저장, 최대 20MB)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 200 }
});

app.use(express.json({ limit: '10mb' }));
app.use(express.static(join(__dirname, 'public')));

// ─────────────────────────────────────────────
// SSE 헬퍼
// ─────────────────────────────────────────────
function send(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// ─────────────────────────────────────────────
// 로컬 폴더 파일 읽기
// ─────────────────────────────────────────────
const SUPPORTED_EXTENSIONS = new Set([
  '.pdf', '.xlsx', '.xls', '.docx', '.doc', '.txt',
  '.jpg', '.jpeg', '.png', '.pptx', '.ppt', '.csv', '.json'
]);

const MIME_MAP = {
  '.pdf': 'application/pdf',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
};

async function readLocalFolder(folderPath) {
  const files = [];
  if (!folderPath) return files;

  try {
    const entries = await readdir(folderPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = extname(entry.name).toLowerCase();
      if (!SUPPORTED_EXTENSIONS.has(ext)) continue;

      const filePath = join(folderPath, entry.name);
      const fileStat = await stat(filePath);
      if (fileStat.size > 20 * 1024 * 1024) continue; // 20MB 초과 스킵

      const buffer = await readFile(filePath);
      files.push({
        originalname: entry.name,
        mimetype: MIME_MAP[ext] || 'application/octet-stream',
        buffer
      });
    }
    console.log(`  📂 로컬 폴더: ${folderPath} → ${files.length}개 파일 로드`);
  } catch (err) {
    console.error(`  ❌ 로컬 폴더 읽기 실패: ${err.message}`);
  }
  return files;
}

// ─────────────────────────────────────────────
// 파일 → Anthropic 메시지 컨텐츠 변환
// ─────────────────────────────────────────────
function buildFileContent(files) {
  const content = [];
  for (const file of files) {
    const { originalname, mimetype, buffer } = file;

    if (mimetype === 'application/pdf') {
      content.push({
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: buffer.toString('base64')
        },
        title: originalname
      });
    } else if (mimetype.startsWith('image/')) {
      content.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: mimetype,
          data: buffer.toString('base64')
        }
      });
    } else if (
      mimetype.includes('spreadsheet') ||
      mimetype.includes('excel') ||
      originalname.endsWith('.xlsx') ||
      originalname.endsWith('.xls')
    ) {
      try {
        const wb = XLSX.read(buffer, { type: 'buffer' });
        let text = `[엑셀 파일: ${originalname}]\n`;
        wb.SheetNames.forEach(sheet => {
          text += `\n=== 시트: ${sheet} ===\n`;
          const ws = wb.Sheets[sheet];
          const rows = XLSX.utils.sheet_to_json(ws, { header: 1 });
          rows.forEach(row => {
            if (row.some(c => c !== null && c !== undefined && c !== '')) {
              text += row.join(' | ') + '\n';
            }
          });
        });
        content.push({ type: 'text', text });
      } catch {
        content.push({ type: 'text', text: `[파일: ${originalname}] (파싱 실패)` });
      }
    } else {
      // 텍스트 파일 등
      try {
        const text = buffer.toString('utf-8');
        content.push({ type: 'text', text: `[파일: ${originalname}]\n${text}` });
      } catch {
        content.push({ type: 'text', text: `[파일: ${originalname}] (읽기 실패)` });
      }
    }
  }
  return content;
}

// ─────────────────────────────────────────────
// 컨텍스트 텍스트 구성
// ─────────────────────────────────────────────
function buildContextText(info, phaseResults) {
  const today = new Date();
  const dateStr = `${today.getFullYear()}년 ${today.getMonth() + 1}월 ${today.getDate()}일`;
  let text = `## 보고서 작성일\n오늘 날짜: ${dateStr} — 보고서 표지의 작성일로 반드시 이 날짜를 사용하세요.\n\n`;
  text += `## 분석 대상 GP 정보\n`;
  text += `- GP명: ${info.gpName}\n`;
  if (info.gpDescription) text += `- GP 설명:\n${info.gpDescription}\n`;
  if (info.lpPurpose) text += `\n## LP 투자 목적\n${info.lpPurpose}\n`;
  if (info.instructions) text += `\n## 분석 지시사항\n${info.instructions}\n`;
  if (info.focusAreas) text += `\n## 중점 분석 영역\n${info.focusAreas}\n`;

  if (phaseResults[1] && Object.keys(phaseResults[1]).length > 0) {
    text += `\n${'='.repeat(60)}\n## Phase 1 분석 결과\n${'='.repeat(60)}\n`;
    for (const [key, result] of Object.entries(phaseResults[1])) {
      text += `\n### [${AGENTS[key]?.name || key}]\n${result}\n`;
    }
  }

  if (phaseResults[2] && Object.keys(phaseResults[2]).length > 0) {
    text += `\n${'='.repeat(60)}\n## Phase 2 분석 결과\n${'='.repeat(60)}\n`;
    for (const [key, result] of Object.entries(phaseResults[2])) {
      text += `\n### [${AGENTS[key]?.name || key}]\n${result}\n`;
    }
  }

  if (phaseResults[3] && Object.keys(phaseResults[3]).length > 0) {
    text += `\n${'='.repeat(60)}\n## Phase 3 검증 결과\n${'='.repeat(60)}\n`;
    for (const [key, result] of Object.entries(phaseResults[3])) {
      text += `\n### [${AGENTS[key]?.name || key}]\n${result}\n`;
    }
  }

  // Phase 4 logic 결과 (finalreport가 참조할 수 있도록)
  if (phaseResults[4]?.logic) {
    text += `\n${'='.repeat(60)}\n## Phase 4 논리 구조 설계 결과 (논리 구조 설계 Agent)\n${'='.repeat(60)}\n`;
    text += phaseResults[4].logic + '\n';
  }

  return text;
}

// ─────────────────────────────────────────────
// 단일 Agent 실행 (SSE 스트리밍)
// ─────────────────────────────────────────────
// 웹서치 tool 정의 (Phase 1 Agent 전용)
const WEB_SEARCH_TOOL = {
  type: 'web_search_20250305',
  name: 'web_search',
  max_uses: 5
};

const WEB_SEARCH_AGENTS = new Set(['pmo', 'team', 'strategy', 'portfolio', 'operation', 'fund']);

async function runAgent(agentKey, info, files, phaseResults, apiKey, model, res, signal, webSearch = false) {
  const agentDef = AGENTS[agentKey];
  const anthropic = new Anthropic({ apiKey });

  if (signal?.aborted) return '';

  console.log(`  ▶ [Phase ${agentDef.phase}] ${agentDef.name} (${agentKey}) 시작`);
  send(res, 'agent_start', {
    agentKey,
    agentName: agentDef.name,
    phase: agentDef.phase,
    description: agentDef.description
  });

  // 사용자 메시지 구성
  const userContent = [];

  // 파일 첨부 (Phase 1에서만 파일 직접 포함, 이후는 파싱 결과 텍스트로)
  if (agentDef.phase === 1 && files.length > 0) {
    userContent.push(...buildFileContent(files));
  }

  // 컨텍스트 텍스트
  userContent.push({
    type: 'text',
    text: buildContextText(info, phaseResults)
  });

  let fullContent = '';
  let inputTokens = 0;
  let outputTokens = 0;

  try {
    const isFinalReport = agentKey === 'finalreport';
    const useWebSearch = webSearch && WEB_SEARCH_AGENTS.has(agentKey);
    const stream = anthropic.messages.stream(
      {
        model: model,
        max_tokens: isFinalReport ? 64000 : 16000,
        system: [{ type: 'text', text: agentDef.systemPrompt, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: userContent }],
        ...(useWebSearch && { tools: [WEB_SEARCH_TOOL] }),
      },
      {
        signal,
        ...(isFinalReport && { headers: { 'anthropic-beta': 'output-128k-2025-02-19' } })
      }
    );

    for await (const chunk of stream) {
      if (signal?.aborted) break;

      if (chunk.type === 'message_start') {
        inputTokens = chunk.message.usage?.input_tokens || 0;
      } else if (chunk.type === 'message_delta' && chunk.usage) {
        outputTokens = chunk.usage.output_tokens || 0;
      } else if (
        chunk.type === 'content_block_delta' &&
        chunk.delta.type === 'text_delta'
      ) {
        const token = chunk.delta.text;
        fullContent += token;
        send(res, 'agent_token', { agentKey, token });
      }
    }

    if (inputTokens > 0 || outputTokens > 0) {
      send(res, 'token_usage', { agentKey, inputTokens, outputTokens });
    }
  } catch (err) {
    if (err.name === 'AbortError' || signal?.aborted) {
      send(res, 'agent_complete', { agentKey, content: fullContent });
      return fullContent;
    }
    console.error(`[${agentKey}] 오류:`, err.message);
    const errMsg = `[Agent 실행 오류: ${err.message}]`;
    fullContent = errMsg;
    send(res, 'agent_token', { agentKey, token: errMsg });
  }

  console.log(`  ✔ [Phase ${agentDef.phase}] ${agentDef.name} (${agentKey}) 완료 — ${fullContent.length.toLocaleString()}자 / in:${inputTokens} out:${outputTokens} tokens`);
  send(res, 'agent_complete', { agentKey, content: fullContent });
  return fullContent;
}

// ─────────────────────────────────────────────
// Phase 실행 (병렬)
// ─────────────────────────────────────────────
async function runPhase(phaseNum, info, files, phaseResults, apiKey, model, res, signal, webSearch = false) {
  if (signal?.aborted) return {};

  const phase = PHASES[phaseNum];
  console.log(`\n[Phase ${phaseNum} 시작] ${phase.name} — 에이전트 ${phase.agents.length}개 병렬 실행 중...`);
  send(res, 'phase_start', {
    phase: phaseNum,
    name: phase.name,
    description: phase.description,
    agents: phase.agents.map(k => ({ key: k, name: AGENTS[k].name }))
  });

  const results = {};

  // 병렬 실행
  await Promise.all(
    phase.agents.map(async (agentKey) => {
      const content = await runAgent(agentKey, info, files, phaseResults, apiKey, model, res, signal, webSearch);
      results[agentKey] = content;
    })
  );

  console.log(`[Phase ${phaseNum} 완료] ${phase.name}`);
  send(res, 'phase_complete', { phase: phaseNum, name: phase.name });
  return results;
}

// ─────────────────────────────────────────────
// 전체 분석 오케스트레이션
// ─────────────────────────────────────────────
async function runAnalysis(info, files, apiKey, model, res, signal, webSearch = false) {
  const phaseResults = { 1: {}, 2: {}, 3: {}, 4: {} };
  const MAX_LOOPS = 2;
  let loopCount = 0;

  // Phase 1
  phaseResults[1] = await runPhase(1, info, files, phaseResults, apiKey, model, res, signal, webSearch);
  if (signal?.aborted) return;

  // Phase 2
  phaseResults[2] = await runPhase(2, info, files, phaseResults, apiKey, model, res, signal);
  if (signal?.aborted) return;

  // Phase 3 (Feedback Loop)
  while (loopCount <= MAX_LOOPS) {
    phaseResults[3] = await runPhase(3, info, files, phaseResults, apiKey, model, res, signal);
    if (signal?.aborted) return;

    const critiqueContent = phaseResults[3]['critique'] || '';
    const score = parseCritiqueScore(critiqueContent);
    const agentScores = parseCritiqueAgentScores(critiqueContent);
    if (agentScores) send(res, 'critique_agent_scores', { scores: agentScores });

    if (score >= 35) {
      send(res, 'critique_pass', { score, message: `품질 검증 통과 (${score}/50점)` });
      break;
    } else {
      loopCount++;
      if (loopCount > MAX_LOOPS) {
        send(res, 'critique_pass', {
          score,
          message: `최대 Loop 횟수 초과 — Phase 4 진행 (${score}/50점)`
        });
        break;
      }
      console.log(`\n[Feedback Loop ${loopCount}] 품질 기준 미달 (${score}/50점) — Phase 2 재분석 진행`);
      send(res, 'feedback_loop', {
        score,
        loop: loopCount,
        message: `품질 기준 미달 (${score}/50점) — Phase 2 재분석 진행 (Loop ${loopCount}/${MAX_LOOPS})`
      });
      phaseResults[2] = await runPhase(2, info, files, phaseResults, apiKey, model, res, signal);
      if (signal?.aborted) return;
    }
  }

  // Phase 4 — 순차 실행: logic → finalreport
  console.log(`\n[Phase 4 시작] ${PHASES[4].name} — 순차 실행 (logic → finalreport)`);
  send(res, 'phase_start', {
    phase: 4,
    name: PHASES[4].name,
    description: PHASES[4].description,
    agents: PHASES[4].agents.map(k => ({ key: k, name: AGENTS[k].name }))
  });
  phaseResults[4] = {};
  phaseResults[4].logic = await runAgent('logic', info, files, phaseResults, apiKey, model, res, signal);
  if (signal?.aborted) return;
  phaseResults[4].finalreport = await runAgent('finalreport', info, files, phaseResults, apiKey, model, res, signal);
  if (signal?.aborted) return;
  console.log(`[Phase 4 완료] ${PHASES[4].name}`);
  send(res, 'phase_complete', { phase: 4, name: PHASES[4].name });

  send(res, 'analysis_complete', {
    message: '모든 분석이 완료되었습니다.',
    finalReport: phaseResults[4]['finalreport'] || ''
  });
}

// ─────────────────────────────────────────────
// 부분 수정 Agent 실행
// ─────────────────────────────────────────────
async function runAgentPartialEdit(agentKey, phaseResults, editInstruction, apiKey, res, signal) {
  const agentDef = AGENTS[agentKey];
  const anthropic = new Anthropic({ apiKey });

  if (signal?.aborted) return '';

  send(res, 'agent_start', {
    agentKey,
    agentName: agentDef.name,
    phase: agentDef.phase,
    description: `부분 수정 중...`
  });

  const previousOutput = phaseResults[agentDef.phase]?.[agentKey] || '';

  const userContent = [{
    type: 'text',
    text: `[기존 분석 결과]\n\n${previousOutput}\n\n[수정 지시사항]\n${editInstruction}\n\n위 기존 분석 결과에서 수정 지시사항에 해당하는 부분만 변경하고, 나머지 내용은 원문 그대로 유지하세요. 전체 보고서 형식으로 출력하세요.`
  }];

  let fullContent = '';
  let inputTokens = 0;
  let outputTokens = 0;

  try {
    const stream = anthropic.messages.stream(
      {
        model: 'claude-sonnet-4-6',
        max_tokens: 4096,
        system: agentDef.systemPrompt,
        messages: [{ role: 'user', content: userContent }]
      },
      { signal }
    );

    for await (const chunk of stream) {
      if (signal?.aborted) break;
      if (chunk.type === 'message_start') {
        inputTokens = chunk.message.usage?.input_tokens || 0;
      } else if (chunk.type === 'message_delta' && chunk.usage) {
        outputTokens = chunk.usage.output_tokens || 0;
      } else if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
        const token = chunk.delta.text;
        fullContent += token;
        send(res, 'agent_token', { agentKey, token });
      }
    }

    if (inputTokens > 0 || outputTokens > 0) {
      send(res, 'token_usage', { agentKey, inputTokens, outputTokens });
    }
  } catch (err) {
    if (err.name === 'AbortError' || signal?.aborted) {
      send(res, 'agent_complete', { agentKey, content: fullContent });
      return fullContent;
    }
    const errMsg = `[수정 오류: ${err.message}]`;
    fullContent = errMsg;
    send(res, 'agent_token', { agentKey, token: errMsg });
  }

  send(res, 'agent_complete', { agentKey, content: fullContent });
  return fullContent;
}

// ─────────────────────────────────────────────
// API 라우트
// ─────────────────────────────────────────────

// 선택 Agent 재작업 (SSE)
app.post('/api/rerun', async (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });

  const { agents, phaseResults, info, apiKey, model: reqModel, sequential } = req.body;
  const model = reqModel || 'claude-sonnet-4-6';

  if (!apiKey) {
    send(res, 'error', { message: 'API Key가 없습니다.' });
    res.end();
    return;
  }

  const abortController = new AbortController();
  res.on('close', () => abortController.abort());

  try {
    if (sequential) {
      // 순차 실행 (Phase 4: logic → finalreport)
      for (const { key, editInstruction } of agents) {
        if (abortController.signal.aborted) break;
        if (editInstruction) {
          await runAgentPartialEdit(key, phaseResults, editInstruction, apiKey, res, abortController.signal);
        } else {
          const result = await runAgent(key, info, [], phaseResults, apiKey, model, res, abortController.signal);
          // 결과를 phaseResults에 반영해서 다음 agent가 참조 가능하도록
          if (!phaseResults[4]) phaseResults[4] = {};
          phaseResults[4][key] = result || '';
        }
      }
    } else {
      await Promise.all(
        agents.map(async ({ key, editInstruction }) => {
          if (editInstruction) {
            return runAgentPartialEdit(key, phaseResults, editInstruction, apiKey, res, abortController.signal);
          } else {
            return runAgent(key, info, [], phaseResults, apiKey, model, res, abortController.signal);
          }
        })
      );
    }

    if (!abortController.signal.aborted) {
      send(res, 'rerun_complete', { agents: agents.map(a => a.key) });
    }
  } catch (err) {
    if (!abortController.signal.aborted) {
      send(res, 'error', { message: `재작업 오류: ${err.message}` });
    }
  }

  res.end();
});

// 분석 시작 (SSE + multipart)
app.post('/api/analyze', (req, res, next) => {
  upload.array('files', 200)(req, res, err => {
    if (err) {
      console.error('Multer 오류:', err);
      return res.status(500).json({ error: err.message });
    }
    next();
  });
}, async (req, res) => {
  // SSE 헤더 설정
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });

  const { gpName, gpDescription, lpPurpose, instructions, focusAreas, apiKey, model, webSearch, localFolderPaths } = req.body;
  const selectedModel = (model === 'claude-opus-4-6') ? 'claude-opus-4-6' : 'claude-sonnet-4-6';
  const useWebSearch = webSearch === '1' || webSearch === true;
  const uploadedFiles = req.files || [];

  // 로컬 폴더 파일 읽기 (복수 폴더 지원) + 업로드 파일 합치기
  const folderPaths = Array.isArray(localFolderPaths) ? localFolderPaths : (localFolderPaths ? [localFolderPaths] : []);
  const localFileArrays = await Promise.all(folderPaths.map(p => readLocalFolder(p)));
  const localFiles = localFileArrays.flat();
  const files = [...uploadedFiles, ...localFiles];

  if (!gpName) {
    send(res, 'error', { message: 'GP명은 필수 입력 항목입니다.' });
    res.end();
    return;
  }

  if (!apiKey) {
    send(res, 'error', { message: 'Anthropic API Key를 입력해주세요.' });
    res.end();
    return;
  }

  // 클라이언트 연결 해제 시 분석 중단
  const abortController = new AbortController();
  res.on('close', () => abortController.abort());

  const info = { gpName, gpDescription, lpPurpose, instructions, focusAreas };

  if (localFiles.length > 0) {
    send(res, 'local_folder', { paths: folderPaths, fileCount: localFiles.length, fileNames: localFiles.map(f => f.originalname) });
  }
  console.log(`[분석 시작] GP: ${gpName}, 업로드 파일: ${uploadedFiles.length}개, 로컬 폴더 파일: ${localFiles.length}개`);

  try {
    await runAnalysis(info, files, apiKey, selectedModel, res, abortController.signal, useWebSearch);
    console.log(`[분석 완료] GP: ${gpName}`);
  } catch (err) {
    console.error(`[분석 오류] ${err.message}`, err.stack);
    if (!abortController.signal.aborted) {
      send(res, 'error', { message: `분석 중 오류 발생: ${err.message}` });
    }
  }

  res.end();
});

// ─────────────────────────────────────────────
// 서버 재시작 (node --watch 환경에서만 동작)
// ─────────────────────────────────────────────
app.post('/api/restart', (_req, res) => {
  res.json({ ok: true });
  setTimeout(() => process.exit(0), 100);
});

// ─────────────────────────────────────────────
// 서버 시작
// ─────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n${'─'.repeat(50)}`);
  console.log(`  VC DD Agent 서버 실행 중`);
  console.log(`  로컬: http://localhost:${PORT}`);
  console.log(`${'─'.repeat(50)}\n`);
});
