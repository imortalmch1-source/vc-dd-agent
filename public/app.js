// ============================================================
// VC DD Agent — 프론트엔드
// SSE 기반 실시간 Multi-Agent 분석 클라이언트
// ============================================================

// ─── Agent/Phase 메타데이터 (서버와 동기화) ───────────────
const AGENT_META = {
  pmo:         { name: 'PMO Agent',           phase: 1, desc: 'LP 투자검토 총괄 기획 및 업무 분배' },
  team:        { name: '팀 검토 Agent',        phase: 1, desc: 'GP 핵심 인력 구성, 역량, 검증' },
  strategy:    { name: '투자전략 Agent',        phase: 1, desc: 'GP의 투자 대상, 조건, 전략 분석' },
  portfolio:   { name: '포트폴리오 Agent',      phase: 1, desc: 'GP 포트폴리오 및 트랙레코드 분석' },
  operation:   { name: '운영구조 Agent',        phase: 1, desc: '운영방식, 사후관리, 밸류업 역량 분석' },
  fund:        { name: '펀드구조 Agent',        phase: 1, desc: '펀드 법적 구조, LPA 조건 검토' },
  synthesis:   { name: 'DD 종합 Agent',        phase: 2, desc: 'Phase 1 결과 종합, 핵심 출자 논리 구축' },
  alignment:   { name: '투자목적 정합성 Agent', phase: 2, desc: 'LP 투자 목적 정합성 5개 영역 평가' },
  risk:        { name: '리스크 평가 Agent',     phase: 2, desc: '5대 출자 리스크 및 완화장치 평가' },
  insight:     { name: '전략인사이트 Agent',    phase: 2, desc: '출자 의견 및 전략적 시사점 도출' },
  review:      { name: '리뷰 Agent',           phase: 3, desc: '사실관계 및 데이터 정확성 검증' },
  critique:    { name: '비평 Agent',           phase: 3, desc: '5대 기준 정량 품질 평가 (Feedback Loop)' },
  question:    { name: '질문생성 Agent',        phase: 3, desc: 'GP 대상 DD 질문서 도출' },
  logic:       { name: '논리구조 Agent',        phase: 4, desc: '보고서 논리 구조화 및 스토리라인 설계' },
  finalreport: { name: '최종보고 Agent',        phase: 4, desc: '투자위원회 보고용 최종 보고서 생성' },
};

// ─── 상태 ────────────────────────────────────────────────
let attachedFiles = [];
let agentContents = {};  // agentKey → full content
let currentPhase = 0;
let analysisRunning = false;
let completedAgentCount = 0;
const TOTAL_AGENTS = Object.keys(AGENT_META).length;

// 비용 추적 (claude-sonnet-4-6 기준)
const PRICE_INPUT_PER_M = 3.0;   // $3 / 1M input tokens
const PRICE_OUTPUT_PER_M = 15.0; // $15 / 1M output tokens
let totalInputTokens = 0;
let totalOutputTokens = 0;

// 중단용 AbortController
let fetchAbortController = null;

// 분석 시간 추적
let analysisStartTime = null;

// 재작업 상태
let currentModalAgent = null;
let rerunMode = false;
let selectedForRerun = new Set();
let storedPhaseResults = { 1: {}, 2: {}, 3: {}, 4: {} };
let storedInfo = {};

const SESSION_CACHE_KEY = 'vc_dd_session_cache';

function saveSessionCache() {
  try {
    localStorage.setItem(SESSION_CACHE_KEY, JSON.stringify({
      storedPhaseResults,
      storedInfo,
      agentContents
    }));
  } catch (e) { console.warn('세션 캐시 저장 실패:', e.message); }
}

function loadSessionCache() {
  try {
    const raw = localStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return false;
    const { storedPhaseResults: pr, storedInfo: si, agentContents: ac } = JSON.parse(raw);
    if (pr) { Object.assign(storedPhaseResults, pr); }
    if (si) { Object.assign(storedInfo, si); }
    if (ac) { Object.assign(agentContents, ac); }
    return true;
  } catch (e) { return false; }
}

function clearSessionCache() {
  localStorage.removeItem(SESSION_CACHE_KEY);
}

// ─── DOM 초기화 ───────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  setupTabs();
  setupFileUpload();
  setupForm();
  initAgentGrid();
  renderReportHistory();
  restoreSessionCache();
});

function restoreSessionCache() {
  if (!loadSessionCache()) return;

  // 에이전트 카드 내용 복원
  Object.entries(agentContents).forEach(([key, content]) => {
    if (content) {
      updateAgentCardContent(key, content);
      setAgentStatus(key, 'done');
    }
  });

  // finalreport 복원
  const finalReport = agentContents['finalreport'];
  if (finalReport) {
    renderFinalReport(finalReport);
    switchTab('report');
  }

  // 재작업 버튼 표시
  document.getElementById('rerunModeBtn')?.classList.remove('hidden');
  // Phase 4 미실행 시 Phase 4 실행 버튼 표시
  if (!agentContents['finalreport']) {
    document.getElementById('runPhase4Btn')?.classList.remove('hidden');
  }

  console.log('세션 캐시 복원 완료');
}

// ─── 탭 전환 ─────────────────────────────────────────────
function setupTabs() {
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tab-${tab}`).classList.add('active');
    });
  });
}

function switchTab(tabName) {
  document.querySelectorAll('.nav-item').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
}

// ─── 파일 업로드 ──────────────────────────────────────────
function setupFileUpload() {
  const area = document.getElementById('fileUploadArea');
  const input = document.getElementById('fileInput');
  const folderInput = document.getElementById('folderInput');
  const fileSelectBtn = document.getElementById('fileSelectBtn');
  const folderSelectBtn = document.getElementById('folderSelectBtn');

  // 파일 선택 버튼
  fileSelectBtn.addEventListener('click', e => { e.stopPropagation(); input.click(); });
  // 폴더 선택 버튼
  folderSelectBtn.addEventListener('click', e => { e.stopPropagation(); folderInput.click(); });

  // 영역 클릭 시 파일 선택
  area.addEventListener('click', e => {
    if (e.target === area || e.target.classList.contains('upload-icon') ||
        e.target.classList.contains('upload-text') || e.target.classList.contains('upload-hint')) {
      input.click();
    }
  });

  input.addEventListener('change', e => { addFiles(Array.from(e.target.files)); e.target.value = ''; });
  folderInput.addEventListener('change', e => { addFiles(Array.from(e.target.files)); e.target.value = ''; });

  area.addEventListener('dragover', e => { e.preventDefault(); area.classList.add('dragover'); });
  area.addEventListener('dragleave', () => area.classList.remove('dragover'));
  area.addEventListener('drop', e => {
    e.preventDefault();
    area.classList.remove('dragover');
    addFiles(Array.from(e.dataTransfer.files));
  });
}

function addFiles(files) {
  files.forEach(f => {
    if (!attachedFiles.find(x => x.name === f.name && x.size === f.size)) {
      attachedFiles.push(f);
    }
  });
  renderFileList();
}

function removeFile(idx) {
  attachedFiles.splice(idx, 1);
  renderFileList();
}

function getFileIcon(name) {
  const ext = name.split('.').pop().toLowerCase();
  const icons = { pdf: '📄', xlsx: '📊', xls: '📊', docx: '📝', doc: '📝',
                  pptx: '📋', ppt: '📋', jpg: '🖼️', jpeg: '🖼️', png: '🖼️', txt: '📃' };
  return icons[ext] || '📁';
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

function renderFileList() {
  const list = document.getElementById('fileList');
  list.innerHTML = '';
  attachedFiles.forEach((f, i) => {
    const item = document.createElement('div');
    item.className = 'file-item';
    item.innerHTML = `
      <span class="file-item-icon">${getFileIcon(f.name)}</span>
      <span class="file-item-name" title="${f.name}">${f.name}</span>
      <span class="file-item-size">${formatSize(f.size)}</span>
      <button class="file-item-remove" onclick="removeFile(${i})">✕</button>
    `;
    list.appendChild(item);
  });
}

// ─── 폼 제출 ──────────────────────────────────────────────
function setupForm() {
  document.getElementById('analysisForm').addEventListener('submit', e => {
    e.preventDefault();
    startAnalysis();
  });

  document.getElementById('resetBtn').addEventListener('click', () => {
    if (analysisRunning) return;
    document.getElementById('analysisForm').reset();
    attachedFiles = [];
    renderFileList();
    document.getElementById('progressSection').classList.add('hidden');
  });
}

async function startAnalysis() {
  if (analysisRunning) return;

  const apiKey = document.getElementById('apiKey').value.trim();
  const gpName = document.getElementById('gpName').value.trim();
  if (!apiKey || !gpName) {
    alert('API Key와 GP명은 필수 입력입니다.');
    return;
  }

  analysisRunning = true;
  agentContents = {};
  currentPhase = 0;
  completedAgentCount = 0;
  totalInputTokens = 0;
  totalOutputTokens = 0;
  fetchAbortController = new AbortController();
  analysisStartTime = Date.now();

  // UI 초기화
  initAgentGrid();
  updatePhaseBar(0);
  document.getElementById('reportEmpty').classList.remove('hidden');
  document.getElementById('reportContent').classList.add('hidden');
  document.getElementById('reportContent').innerHTML = '';
  document.getElementById('feedbackAlert').classList.add('hidden');
  document.getElementById('emptyState').classList.add('hidden');
  document.getElementById('progressSection').classList.remove('hidden');
  document.getElementById('costSummary').classList.add('hidden');
  updateProgress(0, '');
  showGlobalBanner(true);
  document.querySelector('.nav-badge').classList.remove('hidden');

  // Agent 탭으로 전환
  switchTab('analysis');

  // 상태 표시
  const statusText = document.getElementById('statusText');
  statusText.textContent = '분석 중...';
  statusText.className = 'status-text running';

  // 시작 버튼 비활성화
  const startBtn = document.getElementById('startBtn');
  startBtn.disabled = true;
  startBtn.innerHTML = '<span class="spinner"></span> 분석 중...';

  // info 저장 (재작업 시 사용)
  storedInfo = {
    gpName,
    gpDescription: document.getElementById('gpDescription').value,
    lpPurpose: document.getElementById('lpPurpose').value,
    instructions: document.getElementById('instructions').value,
    focusAreas: document.getElementById('focusAreas').value
  };
  storedPhaseResults = { 1: {}, 2: {}, 3: {}, 4: {} };

  // FormData 구성
  const formData = new FormData();
  formData.append('apiKey', apiKey);
  formData.append('model', document.getElementById('modelSelect').value);
  formData.append('webSearch', document.getElementById('webSearchToggle').checked ? '1' : '0');
  formData.append('gpName', gpName);
  formData.append('gpDescription', document.getElementById('gpDescription').value);
  formData.append('lpPurpose', document.getElementById('lpPurpose').value);
  formData.append('instructions', document.getElementById('instructions').value);
  formData.append('focusAreas', document.getElementById('focusAreas').value);
  document.querySelectorAll('.local-folder-input').forEach(input => {
    const val = input.value.trim();
    if (val) formData.append('localFolderPaths', val);
  });
  attachedFiles.forEach(f => formData.append('files', f));

  // SSE fetch 스트리밍
  try {
    const response = await fetch('/api/analyze', {
      method: 'POST',
      body: formData,
      signal: fetchAbortController.signal
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        if (buffer.trim()) processSSEPart(buffer);
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop();
      parts.forEach(part => processSSEPart(part));
    }
  } catch (err) {
    if (err.name !== 'AbortError') {
      showError(`연결 오류: ${err.message}`);
    }
  }

  // 완료 처리
  analysisRunning = false;
  fetchAbortController = null;
  startBtn.disabled = false;
  startBtn.innerHTML = '<span class="btn-icon">🚀</span> 분석 시작 (14개 Agent 협업)';
  document.querySelector('.nav-badge').classList.add('hidden');
  showGlobalBanner(false);
}

// ─── SSE 파싱 ─────────────────────────────────────────────
function processSSEPart(part) {
  let event = 'message';
  let data = '';

  part.split('\n').forEach(line => {
    if (line.startsWith('event: ')) event = line.slice(7).trim();
    else if (line.startsWith('data: ')) data = line.slice(6).trim();
  });

  if (!data) return;

  let payload;
  try { payload = JSON.parse(data); } catch { return; }

  switch (event) {
    case 'phase_start':   handlePhaseStart(payload); break;
    case 'phase_complete': handlePhaseComplete(payload); break;
    case 'agent_start':   handleAgentStart(payload); break;
    case 'agent_token':   handleAgentToken(payload); break;
    case 'agent_complete': handleAgentComplete(payload); break;
    case 'critique_pass': handleCritiquePass(payload); break;
    case 'feedback_loop': handleFeedbackLoop(payload); break;
    case 'analysis_complete': handleAnalysisComplete(payload); break;
    case 'token_usage':   handleTokenUsage(payload); break;
    case 'rerun_complete': handleRerunComplete(payload); break;
    case 'critique_agent_scores': handleCritiqueAgentScores(payload); break;
    case 'error':         showError(payload.message); break;
  }
}

// ─── 이벤트 핸들러 ────────────────────────────────────────

function handlePhaseStart({ phase, name }) {
  currentPhase = phase;
  updatePhaseBar(phase);
  updateSidebarPhase(phase);
  document.getElementById('statusText').textContent = `${name} 분석 중...`;
  updateProgress(completedAgentCount, name);
}

function handlePhaseComplete({ phase }) {
  updatePhaseBarDone(phase);
}

function handleAgentStart({ agentKey }) {
  setAgentStatus(agentKey, 'running');
  if (!agentContents[agentKey]) agentContents[agentKey] = '';
}

function handleAgentToken({ agentKey, token }) {
  if (!agentContents[agentKey]) agentContents[agentKey] = '';
  agentContents[agentKey] += token;
  updateAgentCardContent(agentKey, agentContents[agentKey]);
}

function handleAgentComplete({ agentKey, content }) {
  agentContents[agentKey] = content;
  setAgentStatus(agentKey, 'done');
  updateAgentCardContent(agentKey, content);
  completedAgentCount++;
  updateProgress(completedAgentCount, document.getElementById('progressPhaseLabel').textContent);

  // 재작업을 위해 phaseResults 저장
  const phase = AGENT_META[agentKey]?.phase;
  if (phase) {
    if (!storedPhaseResults[phase]) storedPhaseResults[phase] = {};
    storedPhaseResults[phase][agentKey] = content;
  }

  // Agent 완료마다 세션 캐시 저장 (오류로 중단돼도 복원 가능하도록)
  saveSessionCache();
}

function handleCritiqueAgentScores({ scores }) {
  Object.entries(scores).forEach(([agentKey, score]) => {
    const card = document.getElementById(`card-${agentKey}`);
    if (!card) return;
    // 기존 점수 배지 제거 후 재생성
    card.querySelectorAll('.agent-quality-score').forEach(el => el.remove());
    const badge = document.createElement('span');
    badge.className = 'agent-quality-score';
    badge.textContent = `${score}/10`;
    badge.style.background = score >= 8 ? '#dcfce7' : score >= 6 ? '#fef9c3' : '#fee2e2';
    badge.style.color    = score >= 8 ? '#166534' : score >= 6 ? '#713f12' : '#991b1b';
    card.querySelector('.agent-card-header').appendChild(badge);
  });
}

function handleCritiquePass({ score, message }) {
  const alert = document.getElementById('feedbackAlert');
  alert.classList.remove('hidden');
  alert.style.background = '#f0fdf4';
  alert.style.borderColor = '#86efac';
  alert.style.color = '#166534';
  document.getElementById('feedbackMsg').textContent = `✅ ${message}`;
}

function handleFeedbackLoop({ score, loop, message }) {
  const alert = document.getElementById('feedbackAlert');
  alert.classList.remove('hidden');
  alert.style.background = '#fffbeb';
  alert.style.borderColor = '#fcd34d';
  alert.style.color = '#92400e';
  document.getElementById('feedbackMsg').textContent = `🔄 ${message}`;
}

function updateProgress(count, phaseLabel) {
  const pct = Math.round((count / TOTAL_AGENTS) * 100);

  // 기존 분석탭 내 진행 바
  document.getElementById('progressBarFill').style.width = `${pct}%`;
  document.getElementById('progressCount').textContent = `${count} / ${TOTAL_AGENTS} 완료`;
  if (phaseLabel) document.getElementById('progressPhaseLabel').textContent = phaseLabel;

  // 전역 배너
  document.getElementById('gbBarFill').style.width = `${pct}%`;
  document.getElementById('gbCount').textContent = `${count} / ${TOTAL_AGENTS}`;
  if (phaseLabel) document.getElementById('gbPhaseLabel').textContent = phaseLabel;
}

function showGlobalBanner(show) {
  document.getElementById('gbSpinner').classList.toggle('hidden', !show);
  if (!show) document.getElementById('gbPhaseLabel').textContent = '대기 중';
}

// ─── 로컬 폴더 복수 입력 ─────────────────────────────────
function addLocalFolder() {
  const list = document.getElementById('localFolderList');
  const row = document.createElement('div');
  row.className = 'local-folder-row';
  row.innerHTML = `
    <input type="text" class="form-input local-folder-input"
      placeholder="예: C:\\Users\\USER\\Documents\\GP자료">
    <button type="button" class="local-folder-remove-btn" onclick="removeLocalFolder(this)" title="삭제">✕</button>
  `;
  list.appendChild(row);
}

function removeLocalFolder(btn) {
  const list = document.getElementById('localFolderList');
  if (list.children.length <= 1) {
    // 마지막 하나는 삭제 대신 비우기
    list.querySelector('.local-folder-input').value = '';
    return;
  }
  btn.closest('.local-folder-row').remove();
}

async function restartServer() {
  const btn = document.querySelector('.restart-btn');
  btn.disabled = true;
  btn.textContent = '재시작 중...';
  try {
    await fetch('/api/restart', { method: 'POST' });
  } catch (_) { /* server may close before responding */ }
  // Poll until server is back up
  const poll = async () => {
    try {
      const r = await fetch('/');
      if (r.ok) { location.reload(); return; }
    } catch (_) {}
    setTimeout(poll, 600);
  };
  setTimeout(poll, 1000);
}

function stopAnalysis() {
  if (!fetchAbortController) return;
  fetchAbortController.abort();
  const statusText = document.getElementById('statusText');
  statusText.textContent = '분석 중단됨';
  statusText.className = 'status-text';
  document.getElementById('gbPhaseLabel').textContent = '분석 중단됨';
}

function handleTokenUsage({ inputTokens, outputTokens }) {
  totalInputTokens += inputTokens || 0;
  totalOutputTokens += outputTokens || 0;
  const cost = (totalInputTokens / 1_000_000 * PRICE_INPUT_PER_M) +
               (totalOutputTokens / 1_000_000 * PRICE_OUTPUT_PER_M);
  document.getElementById('gbCost').textContent = `$${cost.toFixed(3)}`;
}

function handleAnalysisComplete({ finalReport }) {
  const statusText = document.getElementById('statusText');
  statusText.textContent = '분석 완료';
  statusText.className = 'status-text done';

  updateProgress(TOTAL_AGENTS, '분석 완료');
  document.getElementById('progressBarFill').style.background = 'var(--success)';
  document.getElementById('gbBarFill').style.background = '#10b981';
  document.getElementById('gbPhaseLabel').textContent = '분석 완료';
  document.getElementById('rerunModeBtn').classList.remove('hidden');

  // 보고서 탭에 비용 표시
  const cost = (totalInputTokens / 1_000_000 * PRICE_INPUT_PER_M) +
               (totalOutputTokens / 1_000_000 * PRICE_OUTPUT_PER_M);
  const elapsedSec = analysisStartTime ? Math.round((Date.now() - analysisStartTime) / 1000) : 0;
  const elapsedStr = elapsedSec >= 60
    ? `${Math.floor(elapsedSec / 60)}분 ${elapsedSec % 60}초`
    : `${elapsedSec}초`;
  document.getElementById('costInputTokens').textContent = totalInputTokens.toLocaleString() + ' tokens';
  document.getElementById('costOutputTokens').textContent = totalOutputTokens.toLocaleString() + ' tokens';
  document.getElementById('costTotal').textContent = `$${cost.toFixed(3)}`;
  document.getElementById('costElapsed').textContent = elapsedStr;
  document.getElementById('costSummary').classList.remove('hidden');

  updatePhaseBar(5); // 모든 phase 완료

  // 최종 보고서 렌더링
  const reportContent = finalReport || agentContents['finalreport'] || '';
  console.log('handleAnalysisComplete 호출됨. finalReport 길이:', finalReport?.length, '/ agentContents 길이:', agentContents['finalreport']?.length);
  if (reportContent && !reportContent.startsWith('[Agent 실행 오류')) {
    setTimeout(() => {
      renderFinalReport(reportContent);
      saveReportToHistory(storedInfo.gpName || 'Unknown', reportContent, cost);
      switchTab('report');
    }, 100);
  } else {
    console.warn('보고서 내용 없음 — reportContent:', reportContent?.slice(0, 100));
  }

  // 새로고침 후 재작업 가능하도록 세션 캐시 저장
  saveSessionCache();
}

function showError(msg) {
  const statusText = document.getElementById('statusText');
  statusText.textContent = `오류: ${msg}`;
  statusText.className = 'status-text';
}

// ─── 재작업 ───────────────────────────────────────────────

function rerunCurrentAgent(partial) {
  if (!currentModalAgent) return;
  const instruction = document.getElementById('modalEditInstruction').value.trim();
  if (partial && !instruction) {
    alert('수정 지시사항을 입력해주세요.');
    return;
  }
  document.getElementById('agentModal').classList.add('hidden');
  startRerun([{ key: currentModalAgent, editInstruction: partial ? instruction : null }]);
}

function toggleRerunMode() {
  rerunMode = !rerunMode;
  selectedForRerun.clear();
  updateRerunModeUI();
}

function cancelRerunMode() {
  rerunMode = false;
  selectedForRerun.clear();
  updateRerunModeUI();
}

function toggleAgentRerunSelect(agentKey, e) {
  e.stopPropagation();
  if (selectedForRerun.has(agentKey)) {
    selectedForRerun.delete(agentKey);
  } else {
    selectedForRerun.add(agentKey);
  }
  updateRerunModeUI();
}

function updateRerunModeUI() {
  const btn = document.getElementById('rerunModeBtn');
  const bar = document.getElementById('rerunBar');

  btn.textContent = rerunMode ? '✕ 선택 모드 종료' : '↺ Agent 선택 재작업';
  btn.classList.toggle('btn-primary', rerunMode);
  btn.classList.toggle('btn-ghost', !rerunMode);

  // 각 카드에 체크박스 표시/숨김
  Object.keys(AGENT_META).forEach(key => {
    const card = document.getElementById(`card-${key}`);
    if (!card) return;
    let chk = card.querySelector('.rerun-checkbox');
    if (rerunMode && agentContents[key]) {
      if (!chk) {
        chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.className = 'rerun-checkbox';
        chk.onclick = e => toggleAgentRerunSelect(key, e);
        card.querySelector('.agent-card-header').prepend(chk);
      }
      chk.checked = selectedForRerun.has(key);
      chk.style.display = '';
    } else if (chk) {
      chk.style.display = 'none';
    }
  });

  // 플로팅 바
  const count = selectedForRerun.size;
  if (rerunMode && count > 0) {
    bar.classList.remove('hidden');
    document.getElementById('rerunBarCount').textContent = `${count}개 선택됨`;
  } else {
    bar.classList.add('hidden');
  }
}

function runRerunMode() {
  if (selectedForRerun.size === 0) return;
  const agents = Array.from(selectedForRerun).map(key => ({ key, editInstruction: null }));
  cancelRerunMode();
  startRerun(agents);
}

function runPhase4Only() {
  const apiKey = document.getElementById('apiKey').value.trim();
  if (!apiKey) { alert('API Key를 먼저 입력하세요.'); return; }
  if (analysisRunning) { alert('분석이 진행 중입니다.'); return; }
  document.getElementById('runPhase4Btn')?.classList.add('hidden');
  startRerun([{ key: 'logic', editInstruction: null }, { key: 'finalreport', editInstruction: null }]);
}

async function startRerun(agents) {
  const apiKey = document.getElementById('apiKey').value.trim();
  if (!apiKey) { alert('API Key를 먼저 입력하세요.'); return; }
  if (analysisRunning) { alert('분석이 진행 중입니다.'); return; }

  analysisRunning = true;
  fetchAbortController = new AbortController();
  showGlobalBanner(true);
  document.getElementById('gbPhaseLabel').textContent = '재작업 중...';
  document.getElementById('rerunModeBtn').classList.add('hidden');

  // 해당 agent 카드만 running 상태로
  agents.forEach(({ key }) => {
    setAgentStatus(key, 'running');
    agentContents[key] = '';
  });

  try {
    const response = await fetch('/api/rerun', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agents,
        phaseResults: storedPhaseResults,
        info: storedInfo,
        apiKey,
        model: document.getElementById('modelSelect').value,
        sequential: agents.some(a => a.key === 'logic' || a.key === 'finalreport')
      }),
      signal: fetchAbortController.signal
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        if (buffer.trim()) processSSEPart(buffer);
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop();
      parts.forEach(part => processSSEPart(part));
    }
  } catch (err) {
    if (err.name !== 'AbortError') showError(`재작업 오류: ${err.message}`);
  }

  analysisRunning = false;
  fetchAbortController = null;
  showGlobalBanner(false);
  document.getElementById('rerunModeBtn').classList.remove('hidden');
}

function handleRerunComplete({ agents: doneAgents }) {
  doneAgents.forEach(key => {
    // storedPhaseResults 갱신
    const phase = AGENT_META[key]?.phase;
    if (phase) {
      if (!storedPhaseResults[phase]) storedPhaseResults[phase] = {};
      storedPhaseResults[phase][key] = agentContents[key] || '';
    }
  });
  saveSessionCache();
  // finalreport 포함 시 보고서 탭 렌더링
  if (doneAgents.includes('finalreport') && agentContents['finalreport']) {
    setTimeout(() => renderFinalReport(agentContents['finalreport']), 100);
  }
}

// ─── Agent Grid ───────────────────────────────────────────
function initAgentGrid() {
  const grid = document.getElementById('agentGrid');
  grid.innerHTML = '';

  Object.entries(AGENT_META).forEach(([key, meta]) => {
    const card = document.createElement('div');
    card.className = 'agent-card';
    card.id = `card-${key}`;
    card.onclick = () => openAgentModal(key);

    card.innerHTML = `
      <div class="agent-card-header">
        <span class="agent-phase-badge">Phase ${meta.phase}</span>
        <span class="agent-name">${meta.name}</span>
        <span class="agent-status-icon" id="icon-${key}">⏸️</span>
      </div>
      <div class="agent-card-desc">${meta.desc}</div>
      <div class="agent-card-body" id="body-${key}">
        <div class="agent-waiting">
          <span>대기 중</span>
        </div>
      </div>
    `;
    grid.appendChild(card);
  });
}

function setAgentStatus(agentKey, status) {
  const card = document.getElementById(`card-${agentKey}`);
  const icon = document.getElementById(`icon-${agentKey}`);
  const body = document.getElementById(`body-${agentKey}`);

  if (!card) return;

  card.className = `agent-card ${status}`;

  if (status === 'running') {
    icon.textContent = '⚡';
    body.innerHTML = `<div class="agent-waiting"><div class="spinner"></div><span>분석 중...</span></div>`;
  } else if (status === 'done') {
    icon.textContent = '✅';
  } else if (status === 'error') {
    icon.textContent = '❌';
  }
}

function updateAgentCardContent(agentKey, content) {
  const body = document.getElementById(`body-${agentKey}`);
  if (!body) return;

  // 미리보기: 첫 300자
  const preview = content.slice(0, 300).replace(/[#*`|]/g, '').trim();
  body.innerHTML = `
    <div class="agent-output">${escapeHtml(preview)}</div>
    <div class="agent-view-more" onclick="event.stopPropagation(); openAgentModal('${agentKey}')">전체 보기 →</div>
  `;
}

// ─── Phase Bar ────────────────────────────────────────────
function updatePhaseBar(activePhase) {
  for (let i = 1; i <= 4; i++) {
    const item = document.getElementById(`pbar-${i}`);
    if (!item) continue;
    item.classList.remove('active', 'done');
    if (i < activePhase) item.classList.add('done');
    else if (i === activePhase) item.classList.add('active');
  }

  // 연결선
  document.querySelectorAll('.pbar-line').forEach((line, i) => {
    line.classList.toggle('done', i + 1 < activePhase);
  });
}

function updatePhaseBarDone(phase) {
  const item = document.getElementById(`pbar-${phase}`);
  if (item) { item.classList.remove('active'); item.classList.add('done'); }
}

function updateSidebarPhase(phase) {
  document.querySelectorAll('.phase-step').forEach((el, i) => {
    el.classList.remove('active', 'done');
    if (i + 1 < phase) el.classList.add('done');
    else if (i + 1 === phase) el.classList.add('active');
  });
}

// ─── 모달 ─────────────────────────────────────────────────
function openAgentModal(agentKey) {
  const meta = AGENT_META[agentKey];
  if (!meta) return;
  const content = agentContents[agentKey] || '';

  currentModalAgent = agentKey;
  document.getElementById('modalAgentName').textContent = meta.name;
  document.getElementById('modalAgentDesc').textContent = `Phase ${meta.phase} — ${meta.desc}`;
  document.getElementById('modalEditInstruction').value = '';
  document.getElementById('agentModal').classList.remove('hidden');

  const body = document.getElementById('modalContent');
  if (content) {
    try {
      body.innerHTML = typeof marked !== 'undefined' ? parseMarkdown(content) : escapeHtml(content);
    } catch (e) {
      body.innerHTML = `<pre style="white-space:pre-wrap;font-size:13px">${escapeHtml(content)}</pre>`;
    }
    document.getElementById('modalFooter').classList.remove('hidden');
  } else {
    body.innerHTML = '<div style="color:#9ca3af;text-align:center;padding:40px">아직 분석 결과가 없습니다</div>';
    document.getElementById('modalFooter').classList.add('hidden');
  }
}

function closeModal(e) {
  if (e.target.id === 'agentModal') {
    document.getElementById('agentModal').classList.add('hidden');
  }
}

// ─── 최종 보고서 ──────────────────────────────────────────
// [추정] 마커만 뱃지로 표시
function applyAnnotations(html) {
  return html.replace(/\[추정\]/g, '<span class="annotation">[추정]</span>');
}

// 표를 스크롤 wrapper로 감싸기 (display:block 대신 wrapper 방식)
function wrapTables(html) {
  return html
    .replace(/<table/g, '<div class="table-wrapper"><table')
    .replace(/<\/table>/g, '</table></div>');
}

function parseMarkdown(content) {
  if (typeof marked === 'undefined') return `<pre style="white-space:pre-wrap">${escapeHtml(content)}</pre>`;
  return wrapTables(applyAnnotations(marked.parse(content)));
}

function renderFinalReport(markdown) {
  if (!markdown) { console.warn('renderFinalReport: 내용 없음'); return; }
  const empty = document.getElementById('reportEmpty');
  const content = document.getElementById('reportContent');

  empty.classList.add('hidden');
  content.classList.remove('hidden');

  console.log('renderFinalReport 호출됨, 길이:', markdown.length);
  try {
    content.innerHTML = typeof marked !== 'undefined' ? parseMarkdown(markdown) : `<pre style="white-space:pre-wrap">${escapeHtml(markdown)}</pre>`;
  } catch (e) {
    console.error('마크다운 렌더링 실패, plain text로 표시:', e.message);
    content.innerHTML = `<pre style="white-space:pre-wrap">${escapeHtml(markdown)}</pre>`;
  }

  // 보고서 탭에 배지 표시
  const reportNav = document.querySelector('[data-tab="report"]');
  if (reportNav) {
    const existing = reportNav.querySelector('.nav-badge-report');
    if (!existing) {
      const badge = document.createElement('span');
      badge.className = 'nav-badge';
      badge.style.background = '#10b981';
      badge.textContent = 'New';
      badge.style.animation = 'none';
      reportNav.appendChild(badge);
    }
  }
}

function copyReport() {
  const content = agentContents['finalreport'] || '';
  if (!content) { alert('보고서가 없습니다.'); return; }
  navigator.clipboard.writeText(content).then(() => alert('보고서가 클립보드에 복사되었습니다.'));
}

function downloadPDF() {
  const content = agentContents['finalreport'] || '';
  if (!content) { alert('보고서가 없습니다.'); return; }

  // 인쇄 대화상자에서 "PDF로 저장" 선택
  const printWin = window.open('', '_blank');
  const html = parseMarkdown(content);
  printWin.document.write(`<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <title>출자검토 보고서</title>
  <style>
    @page { size: A4; margin: 20mm 18mm; }
    * { box-sizing: border-box; }
    body { font-family: 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', sans-serif; font-size: 10.5pt; line-height: 1.8; color: #111; margin: 0; }
    h1 { font-size: 18pt; border-bottom: 3px solid #4f46e5; padding-bottom: 8px; margin: 0 0 16px; }
    h2 { font-size: 13pt; border-left: 4px solid #4f46e5; padding-left: 8px; margin: 24px 0 8px; }
    h3 { font-size: 11pt; margin: 16px 0 6px; }
    h4 { font-size: 10.5pt; margin: 12px 0 4px; }
    p { margin: 6px 0; }
    ul, ol { margin: 6px 0; padding-left: 20px; }
    li { margin: 2px 0; }
    .table-wrapper { width: 100%; overflow: visible; }
    table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 9.5pt; table-layout: auto; word-break: keep-all; word-wrap: break-word; }
    thead { display: table-header-group; }
    th { background: #1e1b4b; color: #fff; padding: 5px 8px; text-align: left; font-weight: 600; border: 1px solid #1e1b4b; }
    td { border: 1px solid #ccc; padding: 5px 8px; vertical-align: top; }
    tr { page-break-inside: avoid; }
    tr:nth-child(even) td { background: #f9fafb; }
    hr { border: none; border-top: 1px solid #e5e7eb; margin: 16px 0; }
    blockquote { border-left: 3px solid #e5e7eb; margin: 8px 0; padding-left: 12px; color: #555; }
    .annotation { display: inline; font-size: 0.78em; font-weight: 600; color: #4f46e5; background: #ede9fe; border-radius: 3px; padding: 1px 4px; margin-left: 3px; }
    @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
  </style>
</head>
<body>${html}</body>
</html>`);
  printWin.document.close();
  printWin.focus();
  setTimeout(() => { printWin.print(); printWin.close(); }, 300);
}

function downloadWord() {
  const content = agentContents['finalreport'] || '';
  if (!content) { alert('보고서가 없습니다.'); return; }

  const html = parseMarkdown(content);
  const wordHtml = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:w="urn:schemas-microsoft-com:office:word"
      xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="utf-8">
  <title>출자검토 보고서</title>
  <!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View></w:WordDocument></xml><![endif]-->
  <style>
    body { font-family: '맑은 고딕', Arial, sans-serif; font-size: 11pt; line-height: 1.8; color: #111; }
    h1 { font-size: 18pt; font-weight: bold; color: #1e1b4b; border-bottom: 2pt solid #4f46e5; padding-bottom: 6pt; }
    h2 { font-size: 13pt; font-weight: bold; color: #1e1b4b; }
    h3 { font-size: 11pt; font-weight: bold; }
    table { border-collapse: collapse; width: 100%; }
    th { background-color: #1e1b4b; color: white; padding: 6pt; border: 1pt solid #ccc; font-weight: bold; }
    td { border: 1pt solid #ccc; padding: 6pt; }
    tr:nth-child(even) td { background-color: #f9fafb; }
    p { margin: 6pt 0; }
    ul, ol { margin: 6pt 0; padding-left: 18pt; }
    hr { border: none; border-top: 1pt solid #ccc; }
  </style>
</head>
<body>${html}</body>
</html>`;

  const blob = new Blob(['\ufeff' + wordHtml], { type: 'application/vnd.ms-word;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const today = new Date().toLocaleDateString('ko-KR').replace(/\. /g, '').replace('.', '');
  a.href = url;
  a.download = `출자검토보고서_${today}.doc`;
  a.click();
  URL.revokeObjectURL(url);
}

// ─── 보고서 히스토리 ──────────────────────────────────────
const HISTORY_KEY = 'vc_dd_report_history';
const HISTORY_MAX = 20;

function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); }
  catch { return []; }
}

function saveReportToHistory(gpName, markdown, cost) {
  const list = loadHistory();
  const entry = {
    id: Date.now().toString(),
    gpName: gpName || '(이름 없음)',
    timestamp: new Date().toISOString(),
    cost: `$${cost.toFixed(3)}`,
    markdown
  };
  list.unshift(entry);
  if (list.length > HISTORY_MAX) list.length = HISTORY_MAX;
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch (e) {
    // 용량 초과 시 오래된 항목 제거 후 재시도
    if (list.length > 1) {
      list.length = Math.floor(list.length / 2);
      try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list)); } catch {}
    }
  }
  renderReportHistory();
}

function deleteHistoryEntry(id) {
  const list = loadHistory().filter(e => e.id !== id);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  renderReportHistory();
}

function viewHistoryReport(id) {
  const entry = loadHistory().find(e => e.id === id);
  if (!entry) return;
  const dt = new Date(entry.timestamp);
  const dateStr = dt.toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' });
  const timeStr = dt.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  document.getElementById('modalAgentName').textContent = `📄 ${escapeHtml(entry.gpName)} 보고서`;
  document.getElementById('modalAgentDesc').textContent = `${dateStr} ${timeStr} · ${entry.cost}`;
  document.getElementById('modalContent').innerHTML = parseMarkdown(entry.markdown);
  document.getElementById('modalFooter').classList.add('hidden');
  document.getElementById('agentModal').classList.remove('hidden');
}

function toggleHistorySection() {
  const list = document.getElementById('reportHistoryList');
  const icon = document.getElementById('historyToggleIcon');
  const collapsed = list.classList.toggle('hidden');
  icon.textContent = collapsed ? '▶' : '▼';
}

function renderReportHistory() {
  const list = loadHistory();
  const countEl = document.getElementById('historyCount');
  const listEl = document.getElementById('reportHistoryList');
  if (!listEl) return;

  countEl.textContent = list.length > 0 ? `(${list.length}개)` : '';

  if (list.length === 0) {
    listEl.innerHTML = '<div class="history-empty">저장된 보고서가 없습니다</div>';
    return;
  }

  listEl.innerHTML = list.map(e => {
    const dt = new Date(e.timestamp);
    const dateStr = dt.toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' });
    const timeStr = dt.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
    return `
      <div class="history-row">
        <div class="history-row-info">
          <span class="history-gp">${escapeHtml(e.gpName)}</span>
          <span class="history-date">${dateStr} ${timeStr}</span>
          <span class="history-cost">${e.cost}</span>
        </div>
        <div class="history-row-actions">
          <button class="btn btn-ghost btn-sm" onclick="viewHistoryReport('${e.id}')">보기</button>
          <button class="btn btn-ghost btn-sm history-del-btn" onclick="deleteHistoryEntry('${e.id}')">삭제</button>
        </div>
      </div>
    `;
  }).join('');
}

// ─── 유틸 ─────────────────────────────────────────────────
function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
