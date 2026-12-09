import Link from 'next/link'
import { ArrowRight, BarChart3, ExternalLink, Globe2, Settings, SlidersHorizontal } from 'lucide-react'

const card = 'rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6'
const entrance = 'inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-700'

export default function SystemSettings() {
  return (
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 text-slate-900 sm:px-6 xl:px-8 xl:py-9">
      <header className="flex items-center gap-3">
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-slate-900 text-cyan-300">
          <Settings size={21} aria-hidden="true" />
        </span>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">系统设置</h1>
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        <section className={card} aria-labelledby="settings-seo">
          <h2 id="settings-seo" className="flex items-center gap-2 font-semibold"><Globe2 size={18} className="text-cyan-700" aria-hidden="true" /> 搜索与分享</h2>
          <dl className="my-4 space-y-3 text-sm">
            <div>
              <dt className="font-medium">搜索结果描述（Meta Description）</dt>
              <dd className="mt-1 text-slate-600">给搜索引擎一段页面摘要。Google 会按搜索内容决定是否采用。</dd>
            </div>
            <div>
              <dt className="font-medium">分享卡片（Open Graph）</dt>
              <dd className="mt-1 text-slate-600">提供分享链接时用的标题、描述和图片。首页、栏目页和分类页可分别设置。</dd>
            </div>
          </dl>
          <Link className={entrance} href="/admin/growth/topics">管理页面 SEO 和分享图 <ArrowRight size={15} aria-hidden="true" /></Link>
        </section>

        <section className={card} aria-labelledby="settings-defaults">
          <h2 id="settings-defaults" className="flex items-center gap-2 font-semibold"><SlidersHorizontal size={18} className="text-cyan-700" aria-hidden="true" /> 全局默认</h2>
          <p className="my-4 text-sm text-slate-600">管理品牌标题后缀、分享链接的追踪参数、社媒文案模板和保存后自动推送。</p>
          <Link className={entrance} href="/admin/growth/defaults">打开全局默认设置 <ArrowRight size={15} aria-hidden="true" /></Link>
        </section>

        <section className={card} aria-labelledby="settings-analytics">
          <h2 id="settings-analytics" className="flex items-center gap-2 font-semibold"><BarChart3 size={18} className="text-cyan-700" aria-hidden="true" /> 访问统计</h2>
          <p className="my-4 text-sm text-slate-600">ComeBrief 前台已通过站点代码接入 Google Analytics 4。打开统计后台查看流量和访客来源。</p>
          <a className={entrance} href="https://analytics.google.com/" target="_blank" rel="noreferrer">打开 Google Analytics <ExternalLink size={15} aria-hidden="true" /></a>
        </section>
      </div>
    </div>
  )
}
