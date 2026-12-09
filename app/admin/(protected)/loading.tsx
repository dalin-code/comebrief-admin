export default function LoadingAdminPage() {
  return (
    <div role="status" className="mx-auto max-w-7xl px-4 py-6 sm:px-6 xl:px-8">
      <div className="flex items-center gap-3 text-sm font-medium text-slate-600">
        <span aria-hidden="true" className="h-4 w-4 rounded-full border-2 border-slate-200 border-t-cyan-700 motion-safe:animate-spin" />
        正在打开页面…
      </div>
      <div aria-hidden="true" className="mt-5 h-32 rounded-2xl border border-slate-200 bg-white" />
    </div>
  )
}
