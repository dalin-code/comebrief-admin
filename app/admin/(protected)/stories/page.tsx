"use client";

import { notifyRevalidate } from '@/app/admin/_components/growth/actions';
import React, { useState, useEffect } from "react";
import { 
  Plus, Search, BookOpen, Eye, Edit3, Trash2, 
  Layers, Loader2, Image as ImageIcon,
  Star, Clock, AlertCircle
} from "lucide-react";
import { useRouter } from "next/navigation";
import { supabase } from '@/lib/supabase';
import { effectiveStatus, markPublishedLocally, publishDueRows } from '@/lib/scheduled';
import IndexNowButton from '@/app/admin/_components/IndexNowButton';

// --- 🚀 状态呈现 ---
// 与 articles 保持同一套语义：published / draft / scheduled / failed。
// status 列是阶段 0 新增的；列还没到位时退回用老的 active 布尔值推断。
// 「已到点的定时内容」一律按 published 显示 —— 与前台可见性规则同源，
// 避免出现「前台已经上线、后台还写着定时」。
const ROW_STATUS_STYLE: Record<string, string> = {
  published: 'bg-emerald-50 text-emerald-500',
  scheduled: 'bg-indigo-50 text-indigo-500',
  draft: 'bg-slate-100 text-slate-400',
  failed: 'bg-rose-50 text-rose-500',
};

const ROW_STATUS_LABEL: Record<string, string> = {
  published: '已发布',
  scheduled: '定时',
  draft: '草稿',
  failed: '失败',
};

const rowStatus = (row: any): string => effectiveStatus(row);

const formatDateTime = (value?: string | null) => {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export default function StoryListPage() {
  const router = useRouter();
  const [stories, setStories] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const searchQuery = search.trim().toLowerCase();
  const visibleStories = searchQuery
    ? stories.filter((story) => (story.title || "未命名").toLowerCase().includes(searchQuery))
    : stories;

  const loadStories = async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from("stories")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) throw error;

      // 到点的定时故事先真正翻成 published（同时置 active —— 前台按 active 过滤），
      // 再把结果合并回本地状态；写库失败不阻断列表渲染。
      const { flipped } = await publishDueRows(supabase, "stories", data || []);
      setStories(markPublishedLocally(data || [], flipped));
    } catch (err) {
      console.error("加载失败:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStories();
  }, []);

  // 🚀 强化后的删除功能：增加状态反馈
  const handleDelete = async (e: React.MouseEvent, id: string, title: string) => {
    e.stopPropagation(); // 防止触发行点击
    if (!confirm(`确定要永久删除故事《${title}》吗？`)) return;
    
    try {
      const { error } = await supabase.from("stories").delete().eq("id", id);
      if (error) throw error;
      
      await notifyRevalidate();
      alert("删除成功");
      // 立即更新本地状态，不需要等 loadStories，用户体验更丝滑
      setStories(prev => prev.filter(s => s.id !== id));
    } catch (err: any) {
      alert(`删除失败: ${err.message || "未知错误"}`);
      console.error(err);
    }
  };

  // 🚀 主推位切换：与 articles 写法一致，置顶时排到最前
  const toggleFeatured = async (story: any) => {
    const next = !story.is_featured;
    const minOrder = stories.reduce(
      (min, s) => (s.is_featured ? Math.min(min, Number(s.featured_order) || 0) : min),
      0
    );
    const payload = next
      ? { is_featured: true, featured_order: minOrder - 1 }
      : { is_featured: false, featured_order: 0 };

    setStories(prev => prev.map(s => (s.id === story.id ? { ...s, ...payload } : s)));

    const { error } = await supabase.from('stories').update(payload).eq('id', story.id);
    if (error) {
      alert(`主推切换失败：${error.message}（请先执行阶段 0 的 10_schema.sql）`);
      loadStories();
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F9FB] p-6 md:p-10 text-left">
      <div className="max-w-7xl mx-auto">
        
        {/* 头部：紧凑型设计 */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 mb-8">
          <div>
            <div className="flex items-center gap-3">
              <div className="bg-slate-900 p-2 rounded-xl text-white shadow-lg"><BookOpen size={20} /></div>
              <h2 className="text-2xl font-black italic tracking-tighter text-slate-900">Story Studio</h2>
            </div>
          </div>

          <div className="flex items-center gap-3">
             <div className="relative group hidden sm:block">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={14} />
                <input
                  aria-label="按标题搜索故事"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  className="bg-white border border-slate-200 rounded-xl pl-10 pr-4 py-2.5 text-[10px] font-bold outline-none focus:border-slate-900 transition-all w-48 shadow-sm"
                  placeholder="搜索..."
                />
             </div>
             <IndexNowButton className="px-6 py-2.5 rounded-xl text-[10px]" />
             <button 
               onClick={() => router.push('/admin/stories/create')}
               className="bg-slate-900 text-white px-6 py-2.5 rounded-xl text-[10px] font-black tracking-widest hover:bg-black shadow-lg transition-all flex items-center gap-2"
             >
               <Plus size={14} /> 新增
             </button>
          </div>
        </div>

        {/* 列表区域：纤细行设计 */}
        <div className="space-y-3">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-20 text-slate-400">
              <Loader2 className="animate-spin mb-3" size={24} />
              <p className="text-[9px] font-bold tracking-widest">同步中...</p>
            </div>
          ) : visibleStories.length === 0 ? (
            <div className="text-center py-12 bg-white border border-dashed border-slate-200 rounded-[24px]">
              <p className="text-slate-400 font-bold text-xs" role="status">
                {searchQuery ? "没有找到匹配的故事" : "空空如也"}
              </p>
            </div>
          ) : (
            visibleStories.map((story) => {
              const episodeCount = story.raw_data?.chapters?.length || story.raw_data?.episodes?.length || 0;
              return (
                <div 
                  key={story.id} 
                  className="bg-white border border-slate-100 rounded-[20px] p-3 flex items-center gap-6 group hover:shadow-md hover:border-slate-300 transition-all"
                >
                  {/* 小尺寸封面图 */}
                  <div className="w-16 h-16 bg-slate-50 rounded-[14px] overflow-hidden shrink-0 border border-slate-100">
                    {story.cover_url ? (
                      <img src={story.cover_url} className="w-full h-full object-cover" /> 
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-200"><ImageIcon size={20} /></div>
                    )}
                  </div>

                  {/* 核心标题信息 */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-3 mb-1">
                      <h3 className="text-sm font-black text-slate-900 truncate italic tracking-tight">{story.title || "未命名"}</h3>
                      <span className={`text-[8px] font-black px-2 py-0.5 rounded-md ${ROW_STATUS_STYLE[rowStatus(story)] || 'bg-slate-100 text-slate-400'}`}>
                          {ROW_STATUS_LABEL[rowStatus(story)] || rowStatus(story)}
                      </span>
                      {story.is_featured && (
                        <span className="text-[8px] font-black px-2 py-0.5 rounded-md bg-amber-50 text-amber-500 flex items-center gap-1">
                          <Star size={9} fill="currentColor" /> 主推
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-4 text-[9px] font-bold text-slate-400 tracking-widest">
                       <span className="flex items-center gap-1"><Layers size={10}/> {episodeCount} Episodes</span>
                       <span className="flex items-center gap-1"><Eye size={10}/> 0 Views</span>
                       {rowStatus(story) === 'scheduled' && story.scheduled_at && (
                         <span className="flex items-center gap-1 text-indigo-400"><Clock size={10}/> {formatDateTime(story.scheduled_at)}</span>
                       )}
                       {rowStatus(story) === 'failed' && story.publish_error && (
                         <span className="flex items-center gap-1 text-rose-400 max-w-[240px] truncate" title={story.publish_error}>
                           <AlertCircle size={10}/> {story.publish_error}
                         </span>
                       )}
                    </div>
                  </div>

                  {/* 紧凑操作区 */}
                  <div className="flex items-center gap-2 pr-2">
                    <button 
                      onClick={() => toggleFeatured(story)}
                      className={`p-2.5 rounded-xl transition-all shadow-sm ${story.is_featured ? 'bg-amber-50 text-amber-500' : 'bg-slate-50 text-slate-400 hover:bg-amber-50 hover:text-amber-500'}`}
                      title={story.is_featured ? "取消主推" : "设为主推 / 置顶 Banner"}
                    >
                      <Star size={14} fill={story.is_featured ? "currentColor" : "none"} />
                    </button>
                    <button 
                      onClick={() => router.push(`/admin/stories/create?id=${story.id}`)}
                      className="p-2.5 bg-slate-50 text-slate-400 rounded-xl hover:bg-slate-900 hover:text-white transition-all shadow-sm"
                      title="编辑"
                    >
                      <Edit3 size={14} />
                    </button>
                    <button 
                      onClick={(e) => handleDelete(e, story.id, story.title)}
                      className="p-2.5 bg-slate-50 text-slate-400 rounded-xl hover:bg-rose-500 hover:text-white transition-all shadow-sm"
                      title="删除"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
