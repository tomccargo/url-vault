import { VaultPayload } from './types'

export interface ParsedBookmark {
  type: 'bookmark'
  title: string
  url: string
}

export interface ParsedFolder {
  type: 'folder'
  title: string
  children: ParsedNode[]
}

export type ParsedNode = ParsedBookmark | ParsedFolder

/**
 * Escapes special characters for use in HTML attributes or text content.
 */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

/**
 * Serializes a VaultPayload into a nested unencrypted HTML structure (lists of folders and links).
 */
export function exportToHtml(vault: VaultPayload): string {
  const folders = new Map(vault.folders.map((f) => [f.id, f]))
  const bookmarks = new Map(vault.bookmarks.map((b) => [b.id, b]))
  const childrenOrder = vault.childrenOrder

  function buildTree(folderId: string, indent: string = ''): string {
    const order = childrenOrder[folderId] || []
    let html = ''

    for (const childId of order) {
      const bookmark = bookmarks.get(childId)
      if (bookmark && bookmark.deletedAt === null) {
        html += `${indent}<li>\n`
        const escapedUrl = escapeHtml(bookmark.url)
        const escapedTitle = escapeHtml(bookmark.title)
        html += `${indent}  <a href="${escapedUrl}">${escapedTitle}</a>\n`
        html += `${indent}</li>\n`
      } else {
        const folder = folders.get(childId)
        if (folder && folder.deletedAt === null) {
          html += `${indent}<li>\n`
          html += `${indent}  ${escapeHtml(folder.name)}\n`
          html += `${indent}  <ul>\n`
          html += buildTree(folder.id, indent + '    ')
          html += `${indent}  </ul>\n`
          html += `${indent}</li>\n`
        }
      }
    }
    return html
  }

  let result = '<ul>\n'
  result += buildTree(vault.rootFolderId, '  ')
  result += '</ul>'
  return result
}

/**
 * Parses an HTML bookmarks string back into a structured array of bookmark/folder nodes.
 * Uses a robust stateful traversal that can handle standard Netscape bookmark formats
 * as well as malformed exports (like naked folder texts and sub-lists inside ULs,
 * or bad LI elements).
 */
export function parseHtmlBookmarks(htmlString: string): ParsedNode[] {
  const parser = new DOMParser()
  const doc = parser.parseFromString(htmlString, 'text/html')

  // Find all top-level <ul> elements.
  const allUls = doc.getElementsByTagName('ul')
  const topLevelUls: HTMLUListElement[] = []

  for (let i = 0; i < allUls.length; i++) {
    const ul = allUls[i] as HTMLUListElement
    let parent = ul.parentElement
    let isTopLevel = true
    while (parent) {
      const parentTag = parent.tagName.toUpperCase()
      if (parentTag === 'UL' || parentTag === 'LI') {
        isTopLevel = false
        break
      }
      parent = parent.parentElement
    }
    if (isTopLevel) {
      topLevelUls.push(ul)
    }
  }

  // Parses a list element (UL) by iterating over all its child nodes (both elements and text nodes)
  // in order. This handles malformed HTML where text or ULs are naked siblings inside the UL.
  function parseUl(ul: HTMLUListElement): ParsedNode[] {
    const nodes: ParsedNode[] = []

    // We walk through all child nodes (elements, text nodes) of the UL container.
    const childNodes = Array.from(ul.childNodes)
    let pendingFolderName: string | null = null

    for (let i = 0; i < childNodes.length; i++) {
      const node = childNodes[i]

      if (node.nodeType === 3) {
        // Naked text node directly inside UL. Could be a folder title!
        const text = node.textContent?.trim() || ''
        if (text) {
          pendingFolderName = text.replace(/\s+/g, ' ')
        }
      } else if (node.nodeType === 1) {
        const el = node as HTMLElement
        const tag = el.tagName.toUpperCase()

        if (tag === 'LI') {
          // Inside LI, we might have:
          // 1. Text node + UL (Folder)
          // 2. A + UL (Folder with link header)
          // 3. A only (Bookmark)
          // 4. Text node only (Folder with no items)
          let a: HTMLAnchorElement | null = null
          let innerUl: HTMLUListElement | null = null
          let liText = ''

          for (let j = 0; j < el.childNodes.length; j++) {
            const childNode = el.childNodes[j]
            if (childNode.nodeType === 3) {
              liText += childNode.textContent
            } else if (childNode.nodeType === 1) {
              const childEl = childNode as HTMLElement
              const childTag = childEl.tagName.toUpperCase()
              if (childTag === 'A') {
                a = childEl as HTMLAnchorElement
              } else if (childTag === 'UL') {
                innerUl = childEl as HTMLUListElement
              }
            }
          }

          liText = liText.trim().replace(/\s+/g, ' ')

          if (innerUl) {
            // It's a folder
            let title = ''
            if (a) {
              title = a.textContent?.trim() || ''
            }
            if (!title) {
              title = liText
            }
            if (!title) {
              title = 'Untitled Folder'
            }

            nodes.push({
              type: 'folder',
              title,
              children: parseUl(innerUl),
            })
          } else if (a) {
            // Bookmark
            const url = a.getAttribute('href') || ''
            const title = a.textContent?.trim() || ''
            if (url) {
              nodes.push({
                type: 'bookmark',
                title,
                url,
              })
            }
          } else if (liText) {
            // Sibling folder text with no children
            nodes.push({
              type: 'folder',
              title: liText,
              children: [],
            })
          }
        } else if (tag === 'UL') {
          // Naked UL directly inside another UL.
          // It belongs to the pending folder name if we have one.
          const folderTitle = pendingFolderName || 'Untitled Folder'
          pendingFolderName = null // consume it

          nodes.push({
            type: 'folder',
            title: folderTitle,
            children: parseUl(el as HTMLUListElement),
          })
        } else if (tag === 'A') {
          // Naked A link inside UL.
          const url = (el as HTMLAnchorElement).getAttribute('href') || ''
          const title = el.textContent?.trim() || ''
          if (url) {
            nodes.push({
              type: 'bookmark',
              title,
              url,
            })
          }
        }
      }
    }

    // If we have a trailing folder name with no UL following it, treat it as an empty folder
    if (pendingFolderName) {
      nodes.push({
        type: 'folder',
        title: pendingFolderName,
        children: [],
      })
    }

    return nodes
  }

  const result: ParsedNode[] = []
  for (const ul of topLevelUls) {
    result.push(...parseUl(ul))
  }

  return result
}
