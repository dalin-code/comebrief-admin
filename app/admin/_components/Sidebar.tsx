"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Zap, BrainCircuit, ShieldCheck,
  LayoutDashboard, Settings, LogOut, Megaphone, Tags, PenTool, Loader2,
  FolderOpen, CalendarDays
} from "lucide-react";
import { signOutAndRedirect } from "@/lib/clientAuth";

const MENU_GROUPS = [
  { title: "运营", items: [
    { title: "工作台", path: "/admin", icon: <LayoutDashboard size={18} /> },
    { title: "发布队列", path: "/admin/publish-queue", icon: <CalendarDays size={18} /> },
  ] },
  { title: "内容", items: [
    { title: "内容库", path: "/admin/content-library", icon: <FolderOpen size={18} /> },
    { title: "Briefs 简报", path: "/admin/trends", icon: <Zap size={18} /> },
    { title: "Quiz Studio", path: "/admin/quiz-studio", icon: <BrainCircuit size={18} /> },
    { title: "Stories 故事", path: "/admin/stories", icon: <ShieldCheck size={18} /> },
  ] },
  { title: "配置", items: [
    { title: "创作标签", path: "/admin/story-tags", icon: <Tags size={18} /> },
    { title: "写作风格", path: "/admin/story-skills", icon: <PenTool size={18} /> },
    { title: "广告管理", path: "/admin/ads", icon: <Megaphone size={18} /> },
    { title: "系统设置", path: "/admin/settings", icon: <Settings size={18} /> },
  ] },
];

export function Sidebar() {
  const pathname = usePathname();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  /**
   * 退出登录。
   *
   * 这个按钮以前是「纯装饰」—— 只有图标和文字、没有 onClick，点了什么都不发生，
   * 站长自然以为它坏了。现在接上 lib/clientAuth 的 signOutAndRedirect：
   * 先正常登出 → 失败就只清本地票 → 最后**硬跳转**回 /admin/login。
   *
   * 为什么要二次确认：它就贴在侧边栏底部，平时扫菜单很容易手滑点到，
   * 而退出的代价是「这次没保存的稿子白写」。
   */
  const doSignOut = async () => {
    setBusy(true);
    setError("");
    const reason = await signOutAndRedirect();
    // 正常情况这里已经跳走了。能走到这行说明没跳成 —— 把原因留在屏幕上，
    // 别让站长对着一个「点了没反应」的按钮发呆。
    if (reason) setError(`已清掉本地登录态，但没能通知服务器（${reason}）。若页面没跳转，手动刷新一次即可。`);
    setBusy(false);
  };

  return (
    <aside className="flex w-full shrink-0 flex-col border-b border-slate-200 bg-white md:sticky md:top-0 md:z-20 md:h-dvh md:w-56 md:border-b-0 md:border-r">
      <div className="shrink-0 border-b border-slate-100 px-5 py-4 text-xl font-black italic tracking-tight text-slate-900">
        AURA ADMIN
      </div>

      <nav aria-label="管理后台导航" className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-3 sm:grid-cols-3 md:block md:space-y-4 md:overflow-y-auto">
        {MENU_GROUPS.map((group) => (
          <section key={group.title} aria-label={group.title}>
            <h2 className="px-2 pb-1 text-xs font-medium text-slate-500">{group.title}</h2>
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-1">
              {group.items.map((item) => {
                const isCurrentPage = pathname === item.path;
                const isActive = isCurrentPage || (
                  item.path !== "/admin" && pathname.startsWith(`${item.path}/`)
                );
                return (
                  <Link
                    key={item.path}
                    href={item.path}
                    aria-current={isCurrentPage ? "page" : isActive ? "location" : undefined}
                    className={`flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-600 ${
                      isActive
                        ? "bg-slate-900 text-white"
                        : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                    }`}
                  >
                    <span aria-hidden="true" className={isActive ? "shrink-0 text-cyan-300" : "shrink-0"}>{item.icon}</span>
                    {item.title}
                  </Link>
                );
              })}
            </div>
          </section>
        ))}
      </nav>

      <div className="shrink-0 space-y-3 border-t border-slate-100 px-5 py-3">
        {confirming ? (
          <div className="space-y-3">
            <p className="text-[10px] font-black tracking-widest text-slate-400">
              确定退出登录？
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={doSignOut}
                disabled={busy}
                className="flex-1 h-9 rounded-xl bg-rose-500 text-white text-[10px] font-black tracking-widest hover:bg-rose-600 disabled:opacity-50 transition-all flex items-center justify-center gap-2"
              >
                {busy ? <Loader2 size={12} className="animate-spin" /> : <LogOut size={12} />} 退出
              </button>
              <button
                type="button"
                onClick={() => { setConfirming(false); setError(""); }}
                disabled={busy}
                className="flex-1 h-9 rounded-xl border border-slate-200 text-slate-500 text-[10px] font-black tracking-widest hover:bg-slate-50 disabled:opacity-50 transition-all"
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="flex items-center gap-2 text-rose-400 text-[10px] font-black tracking-widest hover:text-rose-600 transition-all"
          >
            <LogOut size={14} /> 退出系统
          </button>
        )}
        {error ? <p className="text-[9px] font-bold text-rose-400 leading-relaxed">{error}</p> : null}
      </div>
    </aside>
  );
}
