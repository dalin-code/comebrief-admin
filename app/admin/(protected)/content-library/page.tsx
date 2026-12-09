import { Suspense } from 'react'
import { ContentLibrary } from '../../_components/ContentLibrary'

export default function ContentLibraryPage() {
  return <Suspense fallback={<p className="p-5 text-sm">正在加载内容库…</p>}><ContentLibrary /></Suspense>
}
