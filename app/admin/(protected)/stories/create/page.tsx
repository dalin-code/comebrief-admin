"use client";

import React, { useState, useRef, useEffect, Suspense } from "react";
import { 
  Plus, BookOpen, Image as ImageIcon, Lock, Save, ChevronLeft, 
  Coins, Trash2, X, CheckCircle2, Menu, UploadCloud, 
  Type, LayoutPanelTop, Eye, Unlock, Loader2, AlertCircle,
  Star, Clock, Sparkles, ChevronDown
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { getFreshAccessToken } from '@/lib/clientAuth';
import { supabase } from '@/lib/supabase';
import { EditorialPreview } from '@/app/admin/_components/EditorialPreview';
import { escapePreviewText, insertIllustration, prepareIllustration, storyPreviewHtml } from '@/lib/editorialPreview';
import StoryTextImport from '@/app/admin/_components/StoryTextImport';
import type { ChapterDraft } from '@/lib/storyImport';
import { contentPathFor } from '@/lib/growth';
import GrowthPanel, {
  EMPTY_GROWTH_DRAFT,
  draftFromRow,
  draftToContentFields,
  type GrowthDraft,
} from '@/app/admin/_components/growth/GrowthPanel';
import { notifyRevalidate } from '@/app/admin/_components/growth/actions';

function PublisherStudioContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const editId = searchParams?.get('id');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const chapterBodyRef = useRef<HTMLTextAreaElement>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [insertingImage, setInsertingImage] = useState(false);
  const comicUploadRef = useRef<HTMLInputElement>(null);
  
  const [currentChapterIndex, setCurrentChapterIndex] = useState(0);
  const [isUploading, setIsUploading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importJsonText, setImportJsonText] = useState("");
  const [toast, setToast] = useState<{ msg: string, type: 'success' | 'error' } | null>(null);

  // --- 🚀 发布策略（与 BRIEFS / QUIZZES 同一套语义）---
  // 默认 published：与原有「保存即上线（active: true）」的行为保持一致。
  const [postStatus, setPostStatus] = useState<'draft' | 'published' | 'scheduled'>('published');
  const [scheduledAt, setScheduledAt] = useState("");
  const [isFeatured, setIsFeatured] = useState(false);
  const [featuredOrder, setFeaturedOrder] = useState(0);

  // SEO / GEO 物料（SQL 52 加在 stories 上的七列）。单独一份状态、默认收起：
  // 日常写作时它挡在正文上面很碍事，但保存时和正文一起落库（不留半截）。
  const [growthDraft, setGrowthDraft] = useState<GrowthDraft>(EMPTY_GROWTH_DRAFT);
  const [growthOpen, setGrowthOpen] = useState(false);
  /** 前台地址（AI 起草拼社媒链接用）；新建时为空。 */
  const [growthUrl, setGrowthUrl] = useState('');

  // --- 核心数据结构 ---
  const [storyData, setStoryData] = useState<any>({
    title: "",
    type: "story", 
    cover_url: "",
    chapters: [
      {
        id: `ch_${Date.now()}`,
        title: "第一章：序幕",
        is_free: true, 
        price: 0,
        content_text: "",
        comic_pages: []
      }
    ]
  });

  const showToast = (msg: string, type: 'success' | 'error') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  };

  // 1. 数据回填
  useEffect(() => {
    if (editId) {
      const fetchWork = async () => {
        const { data, error } = await supabase.from('stories').select('*').eq('id', editId).single();
        if (data && !error && data.raw_data) {
          setStoryData(data.raw_data);
        }
        // 回填发布策略：状态 / 定时时间 / 主推位
        if (data?.status) setPostStatus(data.status);
        if (data?.scheduled_at) {
          const d = new Date(data.scheduled_at);
          const offset = d.getTimezoneOffset() * 60000;
          setScheduledAt(new Date(d.getTime() - offset).toISOString().slice(0, 16));
        }
        setIsFeatured(Boolean(data?.is_featured));
        if (data?.featured_order != null) setFeaturedOrder(Number(data.featured_order) || 0);
        // SEO / GEO 物料：SQL 52 之前这些键不存在，draftFromRow 一律当空处理
        setGrowthDraft(draftFromRow(data));
        setGrowthUrl(contentPathFor('stories', data?.slug || data?.id || ''));
        // 已经填过物料的旧作品直接展开，省一次点击
        setGrowthOpen(Boolean(data?.seo_title || data?.seo_description || data?.ai_tldr_summary));
      };
      fetchWork();
    }
  }, [editId]);

  // 2. 🚀 导入引擎 (修复：先验证，后更新)
  const handleTextImport = async () => {
    if (!importJsonText.trim()) return;
    setIsImporting(true);
    try {
      const batchData = JSON.parse(importJsonText);
      const dataArray = Array.isArray(batchData) ? batchData : [batchData];
      
      if (dataArray.length === 0 || !dataArray[0].chapters) {
        throw new Error("JSON 结构不匹配，缺少 chapters 数组");
      }

      const firstItem = dataArray[0];
      const insertPayload = dataArray.map(item => ({
        id: crypto.randomUUID(),
        title: item.title || "Untitled",
        cover_url: item.cover_url || "",
        active: true,
        content: item.chapters?.[0]?.content_text || "",
        raw_data: item 
      }));

      const { error } = await supabase.from('stories').insert(insertPayload);
      if (error) throw error;
      await notifyRevalidate();

      // 🚀 核心修复：更新状态时直接重置索引，确保不会越界
      setCurrentChapterIndex(0);
      setStoryData({
        title: firstItem.title || "",
        type: firstItem.type || "story",
        cover_url: firstItem.cover_url || "",
        chapters: firstItem.chapters || []
      });

      showToast(`成功导入 ${dataArray.length} 部作品！`, "success");
      setShowImportModal(false);
      setImportJsonText(""); 
    } catch (err: any) {
      showToast(`导入失败: ${err.message}`, "error");
    } finally {
      setIsImporting(false);
    }
  };

  /**
   * 写 stories 表 —— 发布与导入共用。
   *
   * 阶段 0 的 SQL 还没跑时，status / scheduled_at / is_featured 这些列并不存在。
   * 沿用后台已有的「缺列就剔除该字段重试」策略，避免整套保存流程直接失败。
   * insert 时带 .select('id')：新作品导入完要靠它把地址换成 ?id=xxx，
   * 否则用户再点一次保存会又插一条重复作品。
   */
  const writeStoryRow = async (payload: any) => {
    let current: any = { ...payload };
    let lastError: any = null;

    for (let i = 0; i < 12; i++) {
      const res = editId
        ? await supabase.from('stories').update(current).eq('id', editId)
        : await supabase.from('stories').insert([current]).select('id');

      if (!res.error) {
        const rows = (res.data as any[] | null) || [];
        return { ok: true as const, id: (rows[0]?.id as string | undefined) ?? undefined };
      }

      lastError = res.error;
      const msg = String(res.error.message || '');
      const m1 = msg.match(/Could not find the '([^']+)' column/i);
      const m2 = msg.match(/column\s+stories\.([a-zA-Z0-9_]+)\s+does\s+not\s+exist/i);
      const missing = (m1?.[1] || m2?.[1] || '').trim();
      if (missing && Object.prototype.hasOwnProperty.call(current, missing)) {
        const next: any = { ...current };
        delete next[missing];
        current = next;
        continue;
      }
      break;
    }
    return { ok: false as const, error: lastError };
  };

  /**
   * 智能分章的落库路径（StoryTextImport 的 onApply）。
   *
   * 三条硬规则（和「发布」路径刻意分开）：
   *   ① 只写 title / cover_url / content / raw_data —— 不碰 status / active / published_at，
   *      否则「编辑一篇已发布的作品再导入稿件」会把它悄悄下线；
   *   ② 新作品补草稿默认值（status=draft、active=false）；
   *   ③ 新作品写完立刻 router.replace(?id=xxx)，防止重复插入。
   */
  const applyImportedChapters = async (
    chapters: ChapterDraft[],
    mode: 'replace' | 'append'
  ): Promise<boolean> => {
    const existing = Array.isArray(storyData.chapters) ? storyData.chapters : [];
    // 追加时丢掉空占位章（新建作品默认带一章没正文的「第一章：序幕」）
    const kept = existing.filter((c: any) => String(c?.content_text || '').trim().length > 0);
    const nextChapters = mode === 'append' ? [...kept, ...chapters] : chapters;

    const nextTitle =
      String(storyData.title || '').trim() || String(chapters[0]?.title || '').trim() || '未命名作品';
    const nextData = { ...storyData, title: nextTitle, chapters: nextChapters };

    const payload: any = {
      title: nextTitle,
      cover_url: storyData.cover_url || '',
      content: nextChapters[0]?.content_text || '',
      raw_data: nextData,
    };
    if (!editId) {
      payload.status = 'draft';
      payload.active = false;
      payload.scheduled_at = null;
    }

    setIsSaving(true);
    try {
      const result = await writeStoryRow(payload);
      if (result.ok && editId) await notifyRevalidate();
      if (!result.ok) throw result.error || new Error('save failed');

      setStoryData(nextData);
      setCurrentChapterIndex(0);
      if (!editId && result.id) router.replace(`/admin/stories/create?id=${result.id}`);

      const chars = nextChapters.reduce(
        (sum: number, c: any) => sum + String(c?.content_text || '').replace(/\s+/g, '').length,
        0
      );
      showToast(`已导入 ${chapters.length} 章 · ${chars} 字（已存草稿）`, 'success');
      return true;
    } catch (err: any) {
      showToast(`导入写库失败: ${err.message}`, 'error');
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  // 3. 🚀 发布/更新
  const handleFinalSave = async () => {
    if (!storyData.title.trim()) {
      showToast("请输入作品标题", "error");
      return;
    }

    // 定时发布必须给一个未来的时间点
    if (postStatus === 'scheduled') {
      if (!scheduledAt) {
        showToast("请选择定时上线时间", "error");
        return;
      }
      if (new Date(scheduledAt).getTime() <= Date.now()) {
        showToast("定时上线时间必须晚于当前时间", "error");
        return;
      }
    }

    setIsSaving(true);
    try {
      // active 与 status 必须同步维护：
      //   前台按 active 过滤，后台按 status 展示。
      //   只改其中一个，就会出现「后台说已发布、前台看不到」的矛盾。
      //   定时内容先保持不可见，等 cron 到点后一并翻正。
      const isLive = postStatus === 'published';

      const payload: any = {
        title: storyData.title,
        cover_url: storyData.cover_url,
        active: isLive,
        status: postStatus,
        scheduled_at: postStatus === 'scheduled' ? new Date(scheduledAt).toISOString() : null,
        is_featured: isFeatured,
        featured_order: isFeatured ? Number(featuredOrder) || 0 : 0,
        content: storyData.chapters[0]?.content_text || "",
        raw_data: storyData,
        // SQL 52 的七列；列不存在时 writeStoryRow 会逐个摘掉重试
        ...draftToContentFields(growthDraft),
      };
      if (isLive) payload.published_at = new Date().toISOString();

      // 阶段 0 的 SQL 还没跑时，status / scheduled_at / is_featured 这些列并不存在。
      // 缺列重试的那套逻辑收在 writeStoryRow 里（导入路径也用同一份）。
      const saved = await writeStoryRow(payload);
      if (!saved.ok) throw saved.error || new Error('save failed');

      const revalidate = await notifyRevalidate();
      showToast(
        `${postStatus === 'published' ? "连载已发布上线" : postStatus === 'scheduled' ? "已排入定时队列" : "草稿已保存"}${revalidate.ok ? ' · 前台缓存已刷新' : ' · 前台最迟 60 秒可见'}`,
        "success"
      );
      setTimeout(() => router.push('/admin/stories'), 1000);
    } catch (err: any) {
      showToast(`保存失败: ${err.message}`, "error");
    } finally {
      setIsSaving(false);
    }
  };

  // 4. 章节操作 (完全保留你的原版逻辑)
  const addChapter = () => {
    const newCh = {
      id: `ch_${Date.now()}`,
      title: `第 ${storyData.chapters.length + 1} 章`,
      is_free: false,
      price: 99,
      content_text: "",
      comic_pages: []
    };
    setStoryData({ ...storyData, chapters: [...storyData.chapters, newCh] });
    setCurrentChapterIndex(storyData.chapters.length); 
  };

  const removeChapter = (idx: number) => {
    if (storyData.chapters.length <= 1) return;
    const n = storyData.chapters.filter((_: any, i: number) => i !== idx);
    setStoryData({ ...storyData, chapters: n });
    setCurrentChapterIndex(0);
  };

  const handleUpload = async (e: any, target: 'cover' | 'comic') => {
    const files = e.target.files; if (!files?.length) return;
    setIsUploading(true);
    try {
      const urls: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const path = `content/${Date.now()}-${Math.random().toString(36).slice(7)}`;
        const { error } = await supabase.storage.from('aura').upload(path, files[i]);
        if (error) throw error;
        urls.push(supabase.storage.from('aura').getPublicUrl(path).data.publicUrl);
      }
      const newData = { ...storyData };
      if (target === 'cover') newData.cover_url = urls[0];
      else newData.chapters[currentChapterIndex].comic_pages.push(...urls);
      setStoryData(newData);
      showToast("图片上传成功", "success");
    } catch (err: any) { showToast(err.message, "error"); }
    finally { setIsUploading(false); }
  };

  const latestStory = useRef(storyData);
  latestStory.current = storyData;

  async function insertChapterImage(file: File) {
    const chapter = storyData.chapters[currentChapterIndex];
    if (!chapter || insertingImage) return;
    const index = currentChapterIndex;
    const text = String(chapter.content_text || '');
    const position = chapterBodyRef.current?.selectionEnd ?? text.length;
    setInsertingImage(true);
    try {
      const image = await prepareIllustration(file);
      const path = `content/illustration-${crypto.randomUUID()}.webp`;
      const storage = supabase.storage.from('aura');
      await getFreshAccessToken();
      const { error } = await storage.upload(path, image, { cacheControl: '31536000', contentType: 'image/webp' });
      if (error) throw error;
      const url = storage.getPublicUrl(path).data.publicUrl;
      const content_text = insertIllustration(text, position, url, file.name.replace(/\.[^.]+$/, ''));
      if (latestStory.current.chapters[index] !== chapter || String(chapter.content_text || '') !== text) {
        showToast('章节已变更，请回到目标段落重新插入。', 'error');
        return;
      }
      setStoryData(previous => {
        const stillEditing = previous.chapters[index];
        if (stillEditing !== chapter) return previous;
        return { ...previous, chapters: previous.chapters.map((value, i) => i === index ? { ...value, content_text } : value) };
      });
      showToast(`图片已插入 · WebP · ${Math.ceil(image.size / 1024)} KB`, 'success');
      setPreviewOpen(true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '插图失败，请重试。', 'error');
    } finally {
      setInsertingImage(false);
    }
  }

  // 🚀 核心安全防护：防止读空
  const activeChapter = storyData?.chapters?.[currentChapterIndex] || storyData?.chapters?.[0] || {};

  return (
    <div className="h-screen bg-[#F8F9FB] text-slate-900 flex flex-col overflow-hidden font-sans">
      
      {toast && (
        <div className={`fixed top-8 left-1/2 -translate-x-1/2 z-[100] px-8 py-3 rounded-full shadow-2xl flex items-center gap-3 animate-in fade-in slide-in-from-top-6 ${toast.type === 'success' ? 'bg-slate-900 text-white' : 'bg-rose-500 text-white'}`}>
          {toast.type === 'success' ? <CheckCircle2 size={16} className="text-emerald-400" /> : <AlertCircle size={16} />}
          <span className="text-[11px] font-black tracking-widest text-white">{toast.msg}</span>
        </div>
      )}

      {previewOpen && <EditorialPreview type="Story" title={storyData.title}
        html={storyData.chapters.map((chapter, index) => `<section><h2>${escapePreviewText(String(chapter.title || `Chapter ${index + 1}`))}</h2>${storyPreviewHtml(String(chapter.content_text || ''))}</section>`).join('')}
        onClose={() => setPreviewOpen(false)} />}
      {/* Header (1:1 UI 复原) */}
      <header className="h-20 bg-white border-b border-slate-200 px-8 flex items-center justify-between shrink-0 z-30">
        <div className="flex items-center gap-6">
          <button onClick={() => router.back()} className="text-slate-400 p-2 hover:bg-slate-50 rounded-xl transition-all"><ChevronLeft size={20}/></button>
          {/* Format switch: this studio is the Story side; Briefs use the article editor. */}
          <div className="flex bg-slate-100 p-1 rounded-2xl">
            <button onClick={() => router.push('/admin/trends/edit')} className="px-6 py-2.5 rounded-xl text-[11px] font-black text-slate-400 hover:text-slate-600 transition-all">BRIEF · 500–800</button>
            <button onClick={() => undefined} className="px-6 py-2.5 rounded-xl text-[11px] font-black bg-white shadow-sm text-blue-600 transition-all">STORY</button>
          </div>
          <div className="flex bg-slate-100 p-1 rounded-2xl">
            <button onClick={() => setStoryData({...storyData, type: 'story'})} className={`px-6 py-2.5 rounded-xl text-[11px] font-black flex items-center gap-2 transition-all ${storyData.type === 'story' ? 'bg-white shadow-sm text-blue-600' : 'text-slate-400'}`}><Type size={14} /> 故事</button>
            <button onClick={() => setStoryData({...storyData, type: 'comic'})} className={`px-6 py-2.5 rounded-xl text-[11px] font-black flex items-center gap-2 transition-all ${storyData.type === 'comic' ? 'bg-white shadow-sm text-purple-600' : 'text-slate-400'}`}><LayoutPanelTop size={14} /> 漫画</button>
          </div>
        </div>
        <div className="flex items-center gap-4">
          <input className="bg-transparent text-lg font-black italic outline-none w-64 text-right mr-4 text-slate-900 border-b-2 border-transparent focus:border-slate-200" value={storyData.title} onChange={(e) => setStoryData({...storyData, title: e.target.value})} placeholder="输入作品标题..." />
          <button onClick={() => setShowImportModal(true)} className="bg-white border border-slate-200 text-slate-600 px-6 py-3 rounded-2xl text-[10px] font-black flex items-center gap-2 shadow-sm hover:bg-slate-50 transition-all"><UploadCloud size={14} /> 导入</button>
          {storyData.type === 'story' && <button type="button" disabled={insertingImage} onClick={() => setPreviewOpen(true)} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold disabled:opacity-50"><Eye size={16} /> 整篇预览</button>}
          <button onClick={handleFinalSave} disabled={isSaving || insertingImage} className="bg-slate-900 text-white px-8 py-3 rounded-2xl text-[10px] font-black tracking-widest hover:bg-black shadow-xl flex items-center gap-2">
            {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}{' '}
            {postStatus === 'published' ? '发布' : postStatus === 'scheduled' ? '定时发布' : '存草稿'}
          </button>
        </div>
      </header>

      <main className="flex-1 flex overflow-hidden">
        {/* 左侧：连载目录 (带删除逻辑) */}
        <aside className="w-80 bg-white border-r border-slate-200 flex flex-col shrink-0 z-10">
          <div className="p-6 border-b flex justify-between items-center bg-slate-50/50">
             <div className="flex items-center gap-2 text-slate-400 font-black text-[10px] tracking-widest"><Menu size={14}/> 连载目录</div>
             <button onClick={addChapter} className="text-blue-600 hover:scale-110 transition-transform"><Plus size={18}/></button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 space-y-2 no-scrollbar">
             {storyData.chapters?.map((ch: any, idx: number) => (
               <div key={ch.id} className="relative group">
                 <button onClick={() => setCurrentChapterIndex(idx)} className={`w-full text-left p-5 rounded-[24px] border transition-all flex flex-col gap-2 ${currentChapterIndex === idx ? 'bg-slate-900 border-slate-900 text-white shadow-lg' : 'bg-white border-slate-100 text-slate-600 hover:bg-slate-50'}`}>
                   <div className="flex justify-between items-center w-full"><span className={`text-[9px] font-black ${currentChapterIndex === idx ? 'text-slate-400' : 'text-slate-400'}`}>{idx + 1} - Chapter</span>{ch.is_free ? <Unlock size={12} className="text-emerald-400" /> : <Lock size={12} className="text-orange-400" />}</div>
                   <p className="text-xs font-bold italic line-clamp-1">{ch.title || "未命名章节"}</p>
                 </button>
                 {storyData.chapters.length > 1 && (
                    <button onClick={() => removeChapter(idx)} className="absolute -top-1 -right-1 bg-rose-500 text-white p-1.5 rounded-full opacity-0 group-hover:opacity-100 transition-opacity z-20 shadow-md hover:scale-110"><X size={10}/></button>
                 )}
               </div>
             ))}
          </div>
        </aside>

        {/* 中间：画布编辑区 (1:1 UI 复原) */}
        <section className="flex-1 overflow-y-auto p-8 lg:p-12 bg-[#FBFBFC]">
           <div className="max-w-4xl mx-auto space-y-8">

              {/* 🚀 发布策略 */}
              <div className="bg-white rounded-[32px] p-8 border border-slate-200 shadow-sm space-y-6">
                 <div className="flex items-center justify-between flex-wrap gap-4">
                    <h3 className="text-[10px] font-black tracking-[0.4em] text-slate-400 italic flex items-center gap-2 text-left">
                       <Clock size={14}/> 发布策略
                    </h3>
                    <div className="grid grid-cols-3 gap-1.5 p-1.5 bg-slate-50 rounded-2xl border border-slate-100">
                       {(['draft', 'published', 'scheduled'] as const).map(st => (
                          <button
                             key={st}
                             type="button"
                             onClick={() => setPostStatus(st)}
                             className={`px-6 py-2.5 rounded-xl text-[9px] font-black transition-all ${postStatus === st ? 'bg-slate-900 text-white shadow-md' : 'text-slate-400 hover:text-slate-600'}`}
                          >
                             {st === 'draft' ? '草稿' : st === 'published' ? '发布' : '定时'}
                          </button>
                       ))}
                    </div>
                 </div>

                 {postStatus === 'scheduled' && (
                    <div className="space-y-2 p-5 bg-indigo-50/40 rounded-3xl border border-indigo-50 max-w-sm text-left">
                       <label className="text-[8px] font-black tracking-widest text-indigo-500 block ml-1">上线时间</label>
                       <input
                          type="datetime-local"
                          value={scheduledAt}
                          onChange={(e) => setScheduledAt(e.target.value)}
                          className="w-full px-4 py-3 bg-white border border-slate-100 text-xs font-bold rounded-xl text-slate-700 outline-none focus:border-indigo-500"
                       />
                       <p className="text-[8px] text-slate-400 font-bold italic">到点后由 /api/cron/publish 自动翻成已发布。</p>
                    </div>
                 )}

                 <div className="flex items-center gap-6 flex-wrap">
                    <button
                       type="button"
                       onClick={() => setIsFeatured(v => !v)}
                       className={`flex items-center gap-3 px-5 py-3 rounded-2xl border text-[10px] font-black tracking-widest transition-all ${isFeatured ? 'bg-amber-50 border-amber-200 text-amber-600' : 'bg-slate-50 border-transparent text-slate-400 hover:bg-slate-100'}`}
                    >
                       <Star size={14} fill={isFeatured ? 'currentColor' : 'none'} /> 主推 / Banner
                    </button>
                    {isFeatured && (
                       <div className="flex items-center gap-3">
                          <span className="text-[9px] font-black text-slate-400 tracking-widest">排序</span>
                          <input
                             type="number"
                             value={featuredOrder}
                             onChange={(e) => setFeaturedOrder(parseInt(e.target.value) || 0)}
                             className="w-24 bg-slate-50 rounded-xl px-3 py-2.5 text-[11px] font-bold outline-none border border-slate-100"
                          />
                          <span className="text-[8px] text-slate-400 font-bold">越小越前</span>
                       </div>
                    )}
                 </div>
              </div>
              
              <div className="bg-white rounded-[32px] border border-slate-200 shadow-sm overflow-hidden">
                 <button
                    type="button"
                    onClick={() => setGrowthOpen(v => !v)}
                    className="w-full flex items-center justify-between px-8 py-6 hover:bg-slate-50/60 transition-colors"
                 >
                    <span className="text-[10px] font-black tracking-[0.4em] text-slate-400 italic flex items-center gap-2">
                       <Sparkles size={14}/> SEO / GEO 物料
                    </span>
                    <span className="flex items-center gap-2 text-[9px] font-black text-slate-400">
                       {growthDraft.seo_title ? `已填标题 · ${growthDraft.seo_title.length} 字` : '未配置'}
                       <ChevronDown size={14} className={`transition-transform ${growthOpen ? 'rotate-180' : ''}`} />
                    </span>
                 </button>
                 {growthOpen && (
                    <div className="border-t border-slate-100 px-8 py-8">
                       <GrowthPanel
                          scope="content"
                          value={growthDraft}
                          onChange={setGrowthDraft}
                          title={storyData.title}
                          // 当前章节正文喂给 AI；服务端再截到 6000 字符。
                          body={(activeChapter?.content_text || '').slice(0, 6000)}
                          url={growthUrl}
                          disabled={isSaving}
                       />
                       <p className="mt-4 text-[9px] leading-relaxed text-slate-400 font-bold">
                          这些字段跟着右上角的保存按钮一起落库，不需要单独保存；保存后前台缓存会自动刷新。
                       </p>
                    </div>
                 )}
              </div>

              <div className="bg-white rounded-[32px] p-8 border border-slate-200 shadow-sm flex flex-col space-y-4">
                 <label className="text-[10px] font-black text-slate-400 tracking-widest text-left">本章标题</label>
                 <input 
                    className="w-full bg-transparent text-3xl font-black italic outline-none text-slate-900 text-left"
                    value={activeChapter?.title || ""}
                    onChange={(e) => {
                      const n = {...storyData};
                      n.chapters[currentChapterIndex].title = e.target.value;
                      setStoryData(n);
                    }}
                 />
              </div>

              {storyData.type === 'story' ? (
                <div className="bg-white rounded-[40px] border border-slate-200 overflow-hidden shadow-sm h-[600px] flex flex-col">
                   <div className="p-4 border-b border-slate-100 bg-slate-50 flex items-center gap-4 text-slate-400">
                      <BookOpen size={16} />
                      <span className="text-[10px] font-black tracking-widest">正文内容</span>
                      <label className="ml-auto flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
                        <ImageIcon size={16} /> {insertingImage ? '正在插入图片…' : '插入正文图片'}
                        <input type="file" accept="image/png,image/jpeg,image/webp,image/avif" aria-label="插入正文图片" className="sr-only" disabled={insertingImage} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void insertChapterImage(file); }} />
                      </label>
                   </div>
                   <textarea 
                      className="flex-1 p-10 bg-transparent text-lg text-slate-800 leading-loose outline-none resize-none font-serif text-left"
                      ref={chapterBodyRef}
                      readOnly={insertingImage}
                      value={activeChapter?.content_text || ""}
                      onChange={(e) => {
                        const n = {...storyData};
                        n.chapters[currentChapterIndex].content_text = e.target.value;
                        setStoryData(n);
                      }}
                   />
                </div>
              ) : (
                <div className="bg-white rounded-[40px] border border-slate-200 p-8 shadow-sm space-y-8 text-left">
                   <div className="flex items-center justify-between border-b pb-4">
                      <div className="flex items-center gap-3 text-slate-400 font-black text-[10px]">
                        <ImageIcon size={18} /> Comic Pages ({activeChapter?.comic_pages?.length || 0})
                      </div>
                      <input type="file" multiple accept="image/*" className="hidden" ref={comicUploadRef} onChange={(e) => handleUpload(e, 'comic')} />
                      <button onClick={() => comicUploadRef.current?.click()} className="bg-purple-50 text-purple-600 px-6 py-2.5 rounded-xl text-[10px] font-black hover:bg-purple-100 transition-all">+ 添加图片</button>
                   </div>
                   <div className="flex flex-col gap-6 max-w-2xl mx-auto">
                      {activeChapter?.comic_pages?.map((img: string, i: number) => (
                        <div key={i} className="relative group bg-slate-50 rounded-2xl border overflow-hidden shadow-md">
                           <img src={img} className="w-full object-contain" alt="" />
                           <button 
                             onClick={() => {
                               const n = {...storyData};
                               n.chapters[currentChapterIndex].comic_pages.splice(i, 1);
                               setStoryData(n);
                             }}
                             className="absolute top-4 right-4 bg-rose-500 text-white p-2 rounded-full opacity-0 group-hover:opacity-100 transition-all z-20 shadow-lg"
                           >
                             <Trash2 size={16} />
                           </button>
                        </div>
                      ))}
                   </div>
                </div>
              )}
           </div>
        </section>

        {/* 右侧：变现与封面设置 (1:1 UI 复原) */}
        <aside className="w-80 bg-white border-l border-slate-200 p-8 flex flex-col gap-10 overflow-y-auto shrink-0 z-10 text-left">
           <div className="space-y-6">
              <span className="text-[10px] font-black text-slate-400 tracking-widest flex items-center gap-2"><Coins size={14}/> 章节变现</span>
              <div className={`rounded-[32px] p-6 border transition-all ${activeChapter?.is_free ? 'bg-slate-50 border-slate-100' : 'bg-orange-50 border-orange-200'}`}>
                 <div className="flex items-center justify-between mb-4">
                    <span className={`text-[10px] font-black ${activeChapter?.is_free ? 'text-slate-500' : 'text-orange-600'}`}>
                      {activeChapter?.is_free ? '限免阅读' : '付费章节'}
                    </span>
                    <button 
                      onClick={() => {
                        const n = {...storyData};
                        n.chapters[currentChapterIndex].is_free = !n.chapters[currentChapterIndex].is_free;
                        setStoryData(n);
                      }}
                      className={`w-12 h-6 rounded-full relative transition-all ${activeChapter?.is_free ? 'bg-emerald-400' : 'bg-orange-500'}`}
                    >
                      <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-all ${activeChapter?.is_free ? 'left-1' : 'left-7'}`} />
                    </button>
                 </div>
                 {!activeChapter?.is_free && (
                   <div className="space-y-3 pt-2 border-t border-orange-200/50">
                      <label className="text-[9px] font-black text-orange-600/70">售价 (AURA)</label>
                      <div className="flex items-center gap-3 bg-white px-4 py-3 rounded-xl border border-orange-200 shadow-sm">
                          <Coins size={14} className="text-orange-500" />
                          <input className="bg-transparent font-black text-xs outline-none w-full" type="number" value={activeChapter?.price || 0} onChange={(e)=> {const n={...storyData}; n.chapters[currentChapterIndex].price = parseInt(e.target.value)||0; setStoryData(n);}} />
                      </div>
                   </div>
                 )}
              </div>
           </div>

           <div className="space-y-6">
              <span className="text-[10px] font-black text-slate-400 tracking-widest block">作品封面</span>
              <input type="file" className="hidden" ref={fileInputRef} onChange={(e) => handleUpload(e, 'cover')} accept="image/*" />
              <div onClick={() => !isUploading && fileInputRef.current?.click()} className="relative aspect-[3/4] rounded-[32px] bg-slate-50 border-2 border-dashed border-slate-200 flex items-center justify-center overflow-hidden cursor-pointer hover:bg-slate-100 transition-all">
                {isUploading ? (
                  <Loader2 size={24} className="animate-spin text-slate-400"/>
                ) : storyData.cover_url ? (
                  <img src={storyData.cover_url} className="w-full h-full object-cover" />
                ) : (
                  <div className="text-center"><UploadCloud size={32} className="mx-auto text-slate-200 mb-2" /><p className="text-[9px] font-black text-slate-500">设置主封面</p></div>
                )}
              </div>
           </div>
        </aside>

      </main>

      {/* 🚀 导入弹窗：智能分章（整篇 → 当前作品的 N 章）+ 旧的 JSON 批量 */}
      <StoryTextImport
        open={showImportModal}
        onClose={() => setShowImportModal(false)}
        existingCount={storyData.chapters?.length || 0}
        onApply={applyImportedChapters}
        jsonSlot={
          <div className="space-y-4">
            <p className="text-[10px] font-bold text-slate-500 leading-relaxed">
              一份 JSON 数组可一次建【多部独立作品】，正文取每部作品的 chapters[0]。
              只想把一篇长文切成多章，请用左边的「智能分章」。
            </p>
            <textarea
                className="w-full h-64 bg-slate-900 text-emerald-400 p-6 rounded-2xl font-mono text-[11px] outline-none resize-none leading-relaxed"
                value={importJsonText}
                onChange={(e) => setImportJsonText(e.target.value)}
                placeholder="在此粘贴 JSON 数组..."
              />
            <div className="flex justify-end gap-3">
              <button onClick={() => setShowImportModal(false)} className="px-6 py-3 text-[10px] font-black text-slate-500 hover:bg-white rounded-xl transition-all">取消</button>
              <button
                onClick={handleTextImport}
                disabled={isImporting || !importJsonText.trim()}
                className="bg-blue-600 text-white px-10 py-3 rounded-xl text-[10px] font-black tracking-widest shadow-xl disabled:opacity-50"
              >
                {isImporting ? "正在入库..." : "确认批量导入"}
              </button>
            </div>
          </div>
        }
      />

    </div>
  );
}

export default function PublisherStudio() {
  return (
    <Suspense fallback={<div>Loading Studio...</div>}>
      <PublisherStudioContent />
    </Suspense>
  );
}