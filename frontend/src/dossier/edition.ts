import { reportContent } from './content'
import { evidenceKinds, type Edition } from './records'

export function publicEditionDocument(report: string, edition: Edition): string {
  const output = document.implementation.createHTMLDocument(`公开报告 ${report} 第 ${edition.number} 版`)
  output.documentElement.lang = 'zh-CN'
  const encoding = output.createElement('meta')
  encoding.setAttribute('charset', 'utf-8')
  output.head.prepend(encoding)
  const heading = document.createElement('h1')
  heading.textContent = `公开报告 ${report} 第 ${edition.number} 版`
  output.body.append(heading)
  for (const item of edition.sections) {
    // 内阅材料不得随公开件导出，即使被误标为可签发也不外泄。
    if (item.audience !== 'public') continue
    const section = document.createElement('section')
    const title = output.createElement('h2')
    title.textContent = `${evidenceKinds[item.kind].label} · ${item.title}`
    section.append(title, output.adoptNode(reportContent(item.body, 'public')))
    output.body.append(section)
  }
  return '<!doctype html>\n' + output.documentElement.outerHTML
}
