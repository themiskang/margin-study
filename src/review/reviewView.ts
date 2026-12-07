import type MarginStudyPlugin from "../main";
import { Notice } from "obsidian";
import { el, clear } from "../utils/dom";
import { createModal } from "../utils/modal";
import { intervalLabel, isDue, previewInterval } from "../srs";
import type { ReviewLog, ReviewOptions } from "./contracts";
import { questionsForCard, questionWasWrong, ReviewSession } from "./questions";
import type { ReviewQuestion } from "./questions";
import { appendSources, openReviewCardDocument, questionText, renderQuestion } from "./content";
import { appendReviewDrawing, reviewDrawingInput } from "./drawing";
import { handwritingPresetWidth, handwritingPresets } from "../annot/handwritingPresets";
import { openReviewDecks, openReviewDeckBrowser, editReviewCard } from "./decks";
import { createSpeechSession, speechTextFromMarkdown } from "../audio/speech";
import { filterReviewCards, filterAndOrderReviewQuestions } from "./selection";
import { uid } from "../utils/id";
import { nativeReviewStage, reviewIconButton, setReviewFavorite } from "./nativeStage";
import { openCardInkComment } from "../cards/inkComment";
export { openPractice } from "./practice";
/**
 * [INPUT]: 读取卡片、卡组及复习计划，使用问答评分和卡组浏览界面。
 * [OUTPUT]: 提供批量复习、单卡直达、到期题查询与历史入口。
 * [POS]: 单卡直达按需入组。批量复习继续读取现有计划。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function completedReviewHistory(logs: ReviewLog[], cardId?: string, scopeId?: string): ReviewLog[] {
  return logs.filter(log => !log.initialization && (!cardId || log.cardId === cardId) && log.scopeId === scopeId)
    .slice().sort((left, right) => right.reviewedAt.localeCompare(left.reviewedAt));
}

export function openReviewHistory(plugin: MarginStudyPlugin, cardId?: string, deckId?: string): void {
  const deck = deckId ? plugin.store.getReviewDeck(deckId) : plugin.store.reviewDeckForStudySet();
  const records = deck ? plugin.store.reviewLogsForDeck(deck.id).filter(log => !log.initialization && (!cardId || log.cardId === cardId)).slice().sort((a,b) => b.reviewedAt.localeCompare(a.reviewedAt)) : completedReviewHistory(plugin.store.reviewLogs, cardId, plugin.store.activeCanvasId);
  const { modal } = createModal("逐次复习记录");
  const list = el("div", { style: "max-height:65vh;overflow:auto" });
  const more = el("button", { class: "ms-btn", text: "再显示 50 条" }) as HTMLButtonElement;
  let shown = 0;
  const append = () => {
    for (const log of records.slice(shown, shown + 50)) {
      const row = el("div", { class: "ms-card", style: "margin:8px 0" });
      const name = (log.cardSnapshot?.front || plugin.store.getCard(log.cardId)?.front)?.slice(0, 60) || log.cardId;
      row.append(el("div", { text: name }), el("div", { class: "ms-muted", text: `${new Date(log.reviewedAt).toLocaleString()} · ${["", "重来", "困难", "良好", "简单"][log.rating] || log.rating} · ${Math.round(log.elapsedMs / 1000)} 秒${log.undoneAt ? " · 已撤销" : ""}` }),
        el("div", { class: "ms-muted", text: `${log.questionId} · 间隔 ${intervalLabel(log.before.interval)} → ${intervalLabel(log.after.interval)} · ${log.algorithm}` }));
      if (log.commentText) row.append(el("p", { text: log.commentText, style: "white-space:pre-wrap" }));
      if (log.drawing?.length) appendReviewDrawing(row, log.drawing);
      list.append(row);
    }
    shown += 50; more.disabled = shown >= records.length; more.style.display = more.disabled ? "none" : "";
  };
  if (!records.length) list.append(el("p", { text: "还没有逐次复习记录。旧版每日计数继续保留，但不能还原成逐卡历史。", class: "ms-muted" }));
  more.addEventListener("click", append); modal.append(list, more); append();
}

export async function startReview(plugin: MarginStudyPlugin, options: ReviewOptions = {}): Promise<void> {
  await plugin.store.flush();
  const studySetId = options.studySetId ?? (options.scopeId ? plugin.store.canvases.find(canvas => canvas.id === options.scopeId)?.studySetId : undefined) ?? plugin.store.activeStudySetId;
  const saved = plugin.store.studySets.find(set => set.id === studySetId)?.reviewSettings;
  if (studySetId) options = { ...options, studySetId };
  if (saved && !options.wrong) {
    const { dueOnly: _dueOnly, ...filters } = saved;
    options = { ...filters, ...options, studySetId };
  }
  if (options.order === "random" && !options.shuffleSeed) options = { ...options, shuffleSeed: uid("shuffle") };
  if (!options.scopeId && !options.deckId && !options.wrong && plugin.store.reviewDeckForStudySet && !plugin.store.reviewDeckForStudySet(options.studySetId) && (plugin.store.activeStudySetId || !plugin.store.activeReviewDeckId)) {
    openReviewDecks(plugin, { studySetId: options.studySetId, cardIds: options.cardIds }); return;
  }
  const questions = questionsForReview(plugin, options);
  if (!questions.length) { new Notice(options.wrong ? "当前范围没有错题" : "当前范围没有到期的复习题。可先选择卡片加入复习。"); return; }
  const deckId = questions[0].deckId;
  if (deckId && options.presentation !== "score") { openReviewDeckBrowser(plugin, deckId, { ...options, presentation: "browse" }); return; }
  new ReviewModal(plugin, questions, options).open();
}

export async function openSingleCardReview(plugin: MarginStudyPlugin, cardId: string): Promise<boolean> {
  const { store } = plugin;
  try {
    await store.flush();
    const card = store.getCard(cardId);
    const target = card?.groupId ? store.getCard(card.groupId) : card;
    if (!target || target.hidden || target.groupId) {
      new Notice("找不到可复习的卡片");
      return false;
    }
    const set = store.studySets.find(item => item.id === store.activeStudySetId);
    const deck = store.reviewDeckForStudySet()
      ?? store.reviewDecks.find(item => item.cardIds.includes(target.id))
      ?? (store.activeReviewDeckId ? store.getReviewDeck(store.activeReviewDeckId) : undefined)
      ?? store.reviewDecks[0]
      ?? store.createReviewDeck(set ? `${set.name} 复习卡组` : "默认复习卡组", set?.id);
    if (!deck.cardIds.includes(target.id)) store.enqueueReviewInDeck([target.id], deck.id, store.activeCanvasId);
    const options: ReviewOptions = { deckId: deck.id, studySetId: "*", cardIds: [target.id], presentation: "score" };
    const questions = questionsForReview(plugin, options);
    if (questions.length) new ReviewModal(plugin, questions, options).open();
    else await openReviewDeckBrowser(plugin, deck.id, { ...options, presentation: "browse" });
    return true;
  } catch (error) {
    new Notice("无法打开复习卡：" + String(error));
    return false;
  }
}

/** Normal review requires enrollment; wrong-question practice can ignore due times. */
export function questionsForReview(plugin: MarginStudyPlugin, options: ReviewOptions = {}): ReviewQuestion[] {
  const scopeId = options.scopeId ?? plugin.store.activeCanvasId;
  const scopeSet = scopeId ? plugin.store.canvases.find(canvas => canvas.id === scopeId)?.studySetId : undefined;
  const deck = options.deckId ? plugin.store.getReviewDeck(options.deckId) : !options.scopeId ? plugin.store.reviewDeckForStudySet?.(options.studySetId ?? scopeSet) ?? (!plugin.store.activeStudySetId && plugin.store.activeReviewDeckId ? plugin.store.getReviewDeck(plugin.store.activeReviewDeckId) : undefined) : undefined;
  if (options.deckId && !deck) return [];
  const setId = options.studySetId ?? (options.scopeId ? scopeSet : undefined);
  const setCards = deck && !setId ? plugin.store.cards : plugin.store.cardsForStudySet(setId);
  const cards = filterReviewCards(deck ? setCards.filter(card => deck.cardIds.includes(card.id)) : setCards, options);
  if (options.wrong) return filterAndOrderReviewQuestions(plugin.store, cards.flatMap(card => (deck ? plugin.store.deckQuestionsForCard(card.id, deck.id) : questionsForCard(card, scopeId)).filter(question => questionWasWrong(card, question, plugin.store.reviewLogs))), { ...options, deckId: deck?.id });
  const allowed = new Set(cards.map(card => card.id));
  return filterAndOrderReviewQuestions(plugin.store, (deck ? plugin.store.pendingQuestionsForDeck(deck.id) : plugin.store.pendingQuestions(scopeId)).filter(question => allowed.has(question.cardId) && isDue(plugin.store.getReviewState(question.cardId, question.id))), { ...options, deckId: deck?.id });
}

const RATINGS = [
  { grade: 1, label: "重复", className: "again" },
  { grade: 2, label: "难", className: "hard" },
  { grade: 3, label: "良好", className: "good" },
  { grade: 4, label: "易", className: "easy" },
];

class ReviewModal {
  private session: ReviewSession;
  private modal!: HTMLElement;
  private bg!: HTMLElement;
  private close!: () => void;
  private timer: number | undefined;
  private closed = false;
  private generation = 0;
  private clozeVisible = true;
  private speech = createSpeechSession("review");
  private unsubscribeSpeech = () => {};
  private contextReturn?: HTMLElement;
  private remainingFirstPass: Set<string>;
  private gradedQuestions: { id: string; first: boolean }[] = [];
  private removeKeys = () => {};

  constructor(private plugin: MarginStudyPlugin, private questions: ReviewQuestion[], private options: ReviewOptions) {
    this.session = new ReviewSession(questions);
    this.remainingFirstPass = new Set(questions.map(question => question.id));
  }

  open(): void {
    const result = createModal("复习", () => { this.closed = true; this.generation++; this.clearTimer(); this.removeKeys(); this.contextReturn?.remove(); this.unsubscribeSpeech(); this.speech.dispose(); });
    this.modal = result.modal; this.bg = result.bg; this.close = result.close;
    void this.render();
  }

  private clearTimer(): void { if (this.timer !== undefined) window.clearTimeout(this.timer); this.timer = undefined; }
  private latestLogId(): string | undefined { return this.plugin.store.getLatestReviewLog()?.id; }

  private async openContext(open: () => Promise<void>): Promise<void> {
    if (this.closed || this.contextReturn) return;
    this.speech.stop(); this.bg.hidden = true;
    const back = el("button", { class: "ms-btn primary ms-review-context-return", type: "button", text: "返回复习" });
    this.contextReturn = back;
    const resume = () => { back.remove(); this.contextReturn = undefined; if (!this.closed) this.bg.hidden = false; };
    back.addEventListener("click", () => {
      if ([...document.querySelectorAll<HTMLElement>(".ms-modal-bg")].some(layer => layer !== this.bg && !layer.hidden)) { new Notice("请先关闭当前弹窗，再返回复习"); return; }
      resume();
    });
    document.body.append(back);
    try { await open(); }
    catch (error) { resume(); new Notice(`无法打开复习上下文：${String(error)}`); }
  }

  private undoButton(): HTMLButtonElement {
    const button = el("button", { class: "ms-btn", text: "撤销上次评分" });
    button.disabled = !this.session.lastLogId || this.latestLogId() !== this.session.lastLogId;
    button.addEventListener("click", () => {
      if (this.latestLogId() !== this.session.lastLogId) { new Notice("复习记录已变化，请重新打开复习"); return; }
      if (this.plugin.store.undoLastReview()) { this.session.undo(); const graded = this.gradedQuestions.pop(); if (graded?.first) this.remainingFirstPass.add(graded.id); this.speech.stop(); void this.render(); }
    });
    return button;
  }

  private async render(): Promise<void> {
    if (this.closed) return;
    this.clearTimer(); this.removeKeys(); this.speech.stop(); this.unsubscribeSpeech();
    const generation = ++this.generation;
    clear(this.modal);
    const question = this.remainingFirstPass.size ? this.session.current() : undefined, deckId = question?.deckId ?? this.questions[0]?.deckId;
    const name = deckId ? this.plugin.store.getReviewDeck(deckId)?.name || "复习" : "复习";
    const stage = nativeReviewStage(this.modal, this.bg, { name, count: `${Math.min(this.session.answered + 1, this.questions.length)} / ${this.questions.length}`, detail: `已评分 ${this.session.answered} 次 · 待复习 ${this.session.remaining} 题`, closeLabel: "结束复习", onClose: this.close });
    this.modal.classList.add("ms-review-score");
    stage.inspector.append(this.undoButton());
    const fullscreen = el("button", { class: "ms-btn", text: this.bg.classList.contains("is-fullscreen") ? "退出全屏" : "全屏" });
    fullscreen.addEventListener("click", () => { this.bg.classList.toggle("is-fullscreen"); fullscreen.textContent = this.bg.classList.contains("is-fullscreen") ? "退出全屏" : "全屏"; });
    stage.inspector.append(fullscreen);
    const mode = reviewIconButton(deckId ? "浏览卡组" : "问答评分模式", "aq", "ms-native-review-mode is-active");
    mode.addEventListener("click", () => { if (deckId) { this.close(); openReviewDeckBrowser(this.plugin, deckId, this.options); } });
    stage.footer.append(mode, stage.exit);
    if (!question) {
      stage.edit.disabled = true; stage.favorite.disabled = true;
      const completion = el("div", { class: "ms-native-review-completion", role: "status" });
      if (!this.remainingFirstPass.size || !this.session.remaining) {
        completion.append(el("h3", { text: "已到最后一张卡片" }));
        const actions = el("div", { class: "ms-native-review-completion-actions" });
        const restart = el("button", { text: "从头再来一遍", "aria-label": "从头再来一遍" });
        restart.addEventListener("click", () => { this.session = new ReviewSession(this.questions); this.remainingFirstPass = new Set(this.questions.map(item => item.id)); this.gradedQuestions = []; void this.render(); });
        const done = el("button", { text: "完成", "aria-label": "完成" }); done.addEventListener("click", this.close);
        actions.append(restart, done); completion.append(actions);
      } else {
        completion.append(el("p", { text: "短期学习中，到期后继续。" }));
        const remaining = el("div"); completion.append(remaining);
        const update = () => {
          if (this.closed || generation !== this.generation) return;
          const seconds = Math.max(0, Math.ceil((this.session.nextReadyAt - Date.now()) / 1000));
          if (!seconds) { void this.render(); return; }
          remaining.textContent = `下一题约 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒后到期`;
          this.timer = window.setTimeout(update, 1000);
        }; update();
        const done = el("button", { class: "ms-btn", text: "完成" }); done.addEventListener("click", this.close); completion.append(done);
      }
      stage.paper.append(completion); return;
    }
    const card = this.plugin.store.getCard(question.cardId);
    if (!card || card.hidden || card.groupId) { this.session.discard(question.id); this.remainingFirstPass.delete(question.id); void this.render(); return; }
    if (card.typography) { stage.content.style.fontFamily = card.typography.fontFamily; stage.content.style.fontSize = `${card.typography.fontSize}px`; }
    stage.edit.addEventListener("click", () => {
      if (editReviewCard(this.plugin, card, () => { this.close(); startReview(this.plugin, { ...this.options, presentation: "score" }); })) this.speech.stop();
    });
    setReviewFavorite(stage.favorite, !!card.favorite);
    stage.favorite.addEventListener("click", () => { const favorite = !this.plugin.store.getCard(card.id)?.favorite; this.plugin.store.updateCard(card.id, { favorite }); setReviewFavorite(stage.favorite, favorite); });
    appendSources(stage.inspector, this.plugin, card);
    let revealed = false;
    const content = el("div", { class: "ms-review-q" }); stage.content.append(content);
    if (card.title?.trim()) content.append(el("h3", { class: "ms-review-card-title", text: card.title }));
    const face = el("section", { class: "ms-review-question-panel", "aria-label": "复习问题" }); content.append(face);
    let contentGeneration = 0;
    const renderContent = async () => {
      const current = ++contentGeneration, staging = el("div");
      await renderQuestion(staging, this.plugin, card, question, revealed, this.clozeVisible);
      if (!this.closed && generation === this.generation && current === contentGeneration) {
        face.replaceChildren(...staging.childNodes); face.classList.toggle("ms-review-answer-panel", revealed); face.setAttribute("aria-label", revealed ? "复习答案" : "复习问题");
      }
    };
    await renderContent();
    if (this.closed || generation !== this.generation) return;
    const startedAt = Date.now();
    const comment = el("textarea", { class: "ms-input", placeholder: "记录本次复习的想法（可选）", "aria-label": "本次复习批注" });
    const activePreset = this.plugin.activeReader?.getActiveHandwritingPreset?.();
    const presets = handwritingPresets(this.plugin.store.settings);
    const cardPen = this.plugin.activeReader?.getHandwritingPreset?.()
      ?? presets.find(preset => preset.id === activePreset)
      ?? presets.find(preset => preset.type !== "highlighter")
      ?? presets[0];
    const drawing = reviewDrawingInput(cardPen ? { color: cardPen.color, width: handwritingPresetWidth(cardPen, "card"), opacity: cardPen.opacity } : {});
    const response = el("section", { class: "ms-review-response" }); response.append(comment, drawing.element); stage.inspector.append(response);
    const tools = el("div", { class: "ms-review-tools" });
    for (const [mode, label] of [["snapshot", "整卡截图批注"], ["blank", "空白手写"]] as const) {
      const entry = el("button", { class: "ms-btn", text: label });
      entry.addEventListener("click", () => openCardInkComment(this.plugin, card.id, mode, () => { void renderContent(); })); tools.append(entry);
    }
    const speak = el("button", { class: "ms-btn", text: "朗读当前内容" });
    speak.addEventListener("click", () => { void this.speech.start(speechTextFromMarkdown(content.textContent || questionText(card, question, revealed, this.clozeVisible))).then(started => { if (!started && this.speech.state.error) new Notice(this.speech.state.error); }); });
    const pause = el("button", { class: "ms-btn", text: "暂停朗读" });
    pause.addEventListener("click", () => this.speech.state.status === "paused" ? this.speech.resume() : this.speech.pause());
    const stop = el("button", { class: "ms-btn", text: "停止朗读" }); stop.addEventListener("click", () => this.speech.stop());
    const rate = el("select", { class: "ms-select", "aria-label": "复习朗读速度" });
    for (const value of [0.5,0.75,1,1.25,1.5,2,2.5]) rate.append(el("option", { value: String(value), text: `${value}×` }));
    rate.value = String(this.speech.state.rate); rate.addEventListener("change", () => this.speech.setRate(Number(rate.value)));
    this.unsubscribeSpeech = this.speech.subscribe(state => { pause.textContent = state.status === "paused" ? "继续朗读" : "暂停朗读"; pause.disabled = !["speaking", "preparing", "paused"].includes(state.status); });
    const clozeToggle = el("button", { class: "ms-btn", text: this.clozeVisible ? "隐藏挖空" : "显示挖空", "aria-pressed": String(this.clozeVisible), title: "切换当前文本挖空显示；显示答案后方可评分" });
    clozeToggle.addEventListener("click", () => {
      if (revealed) return;
      this.clozeVisible = !this.clozeVisible;
      clozeToggle.textContent = this.clozeVisible ? "隐藏挖空" : "显示挖空"; clozeToggle.setAttribute("aria-pressed", String(this.clozeVisible));
      this.speech.stop(); void renderContent();
    });
    tools.append(clozeToggle, speak, pause, stop, rate); stage.inspector.append(tools);
    const reveal = el("button", { class: "ms-native-review-reveal", text: "显示答案" });
    const grades = el("div", { class: "ms-review-btns", style: "display:none" });
    const context = el("div", { class: "ms-review-context-actions" }); context.hidden = true;
    const documentButton = el("button", { class: "ms-btn", type: "button", text: "查看来源文档" });
    documentButton.disabled = !card.docPath && !card.sources?.some(source => !!source.docPath);
    documentButton.addEventListener("click", () => { void this.openContext(() => openReviewCardDocument(this.plugin, card)); });
    const mindmapButton = el("button", { class: "ms-btn", type: "button", text: "查看所在脑图" });
    mindmapButton.addEventListener("click", () => { void this.openContext(async () => {
      const workspace = this.plugin.studyWorkspace ?? await this.plugin.openStudyWorkspace(undefined, { showHome: false });
      if (!await workspace.revealReviewCardContext(card.id, question.scopeId, this.options.studySetId)) throw new Error("当前学习集没有此卡片的脑图节点");
    }); });
    context.append(documentButton, mindmapButton); stage.paper.append(context);
    const flip = () => {
      revealed = !revealed; this.speech.stop(); void renderContent(); clozeToggle.disabled = revealed;
      reveal.disabled = revealed; reveal.hidden = revealed; grades.style.display = revealed ? "grid" : "none"; context.hidden = !revealed; stage.paper.classList.toggle("has-review-context-actions", revealed); if (revealed) stage.hideTools();
    };
    reveal.addEventListener("click", flip);
    const state = this.plugin.store.getReviewState(card.id, question.id), previewAt = new Date();
    for (const rating of RATINGS) {
      const interval = previewInterval(state, rating.grade, previewAt, deckId ? this.plugin.store.getReviewDeck(deckId)?.maxInterval : undefined);
      const intervalText = intervalLabel(interval).replace(" 分钟", "m").replace(" 小时", "h").replace(" 天", "d");
      const button = el("button", { class: `ms-grade ${rating.className}`, text: `${rating.label} ${intervalText}` });
      button.addEventListener("click", () => {
        if (!revealed || this.closed || generation !== this.generation) return;
        for (const node of grades.querySelectorAll("button")) (node as HTMLButtonElement).disabled = true;
        try {
          const next = this.plugin.store.gradeCard(card.id, rating.grade, { questionId: question.id, scopeId: question.scopeId, deckId: question.deckId, elapsedMs: Math.max(0, Date.now() - startedAt), commentText: comment.value.trim() || undefined, drawing: drawing.value() });
          const logId = this.latestLogId(); if (!logId) throw new Error("评分日志未写入");
          this.session.grade(question, next, logId); this.gradedQuestions.push({ id: question.id, first: this.remainingFirstPass.delete(question.id) }); this.speech.stop(); void this.render();
        } catch (error) { new Notice(`评分失败：${String(error)}`); for (const node of grades.querySelectorAll("button")) (node as HTMLButtonElement).disabled = false; }
      }); grades.append(button);
    }
    stage.footer.append(reveal, grades);
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || this.bg.hidden || !this.bg.isConnected) return;
      const layers = [...document.querySelectorAll<HTMLElement>(".ms-modal-bg")].filter(layer => !layer.hidden);
      if (layers[layers.length - 1] !== this.bg) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']")) return;
      if (event.key === " ") { event.preventDefault(); flip(); return; }
      if (revealed && /^[1-4]$/.test(event.key)) {
        event.preventDefault();
        grades.querySelectorAll<HTMLButtonElement>("button")[Number(event.key) - 1]?.click();
      }
    };
    document.addEventListener("keydown", onKey);
    this.removeKeys = () => document.removeEventListener("keydown", onKey);
  }
}
