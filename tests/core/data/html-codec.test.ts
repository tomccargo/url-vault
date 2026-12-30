import { describe, test, expect } from 'vitest'
import { parseHtmlBookmarks, exportToHtml } from '@core/data/html-codec'
import { VaultModel } from '@core/data/vault-model'
import { VaultPayload } from '@core/data/types'

const EXAMPLE_HTML = `<ul>
  <li>
    <a href="https://example.com/flat">Flat Bookmark</a>
  </li>
  <li>
    Folder A
    <ul>
      <li>
        <a href="https://example.com/a1">Bookmark A1</a>
      </li>
      <li>
        Subfolder B
        <ul>
          <li>
            <a href="https://example.com/b1">Bookmark B1</a>
          </li>
        </ul>
      </li>
    </ul>
  </li>
  <li>
    Folder C (Empty)
    <ul>
    </ul>
  </li>
</ul>`

describe('HTML Bookmarks Codec', () => {
  test('parses HTML bookmark structure correctly', () => {
    const parsed = parseHtmlBookmarks(EXAMPLE_HTML)

    expect(parsed).toHaveLength(3)

    // Flat bookmark
    expect(parsed[0]).toEqual({
      type: 'bookmark',
      title: 'Flat Bookmark',
      url: 'https://example.com/flat',
    })

    // Folder A
    const folderA = parsed[1]
    expect(folderA.type).toBe('folder')
    expect(folderA.title).toBe('Folder A')
    if (folderA.type === 'folder') {
      expect(folderA.children).toHaveLength(2)
      expect(folderA.children[0]).toEqual({
        type: 'bookmark',
        title: 'Bookmark A1',
        url: 'https://example.com/a1',
      })

      // Subfolder B
      const subB = folderA.children[1]
      expect(subB.type).toBe('folder')
      expect(subB.title).toBe('Subfolder B')
      if (subB.type === 'folder') {
        expect(subB.children).toHaveLength(1)
        expect(subB.children[0]).toEqual({
          type: 'bookmark',
          title: 'Bookmark B1',
          url: 'https://example.com/b1',
        })
      }
    }

    // Folder C
    const folderC = parsed[2]
    expect(folderC.type).toBe('folder')
    expect(folderC.title).toBe('Folder C (Empty)')
    if (folderC.type === 'folder') {
      expect(folderC.children).toHaveLength(0)
    }
  })

  test('exports VaultPayload to HTML string correctly', () => {
    // Create a mock vault payload
    const payload: VaultPayload = {
      rootFolderId: 'root',
      dbVersion: 1,
      schemaVersion: 2,
      lastWriterDeviceId: 'device1',
      folders: [
        {
          id: 'root',
          parentId: null,
          name: 'Root',
          createdAt: '2026-07-09T00:00:00Z',
          updatedAt: '2026-07-09T00:00:00Z',
          deletedAt: null,
        },
        {
          id: 'folder1',
          parentId: 'root',
          name: 'Folder 1',
          createdAt: '2026-07-09T00:00:00Z',
          updatedAt: '2026-07-09T00:00:00Z',
          deletedAt: null,
        },
      ],
      bookmarks: [
        {
          id: 'b1',
          parentFolderId: 'root',
          url: 'https://example.com/b1',
          title: 'Bookmark 1',
          tags: [],
          notes: '',
          createdAt: '2026-07-09T00:00:00Z',
          updatedAt: '2026-07-09T00:00:00Z',
          deletedAt: null,
        },
        {
          id: 'b2',
          parentFolderId: 'folder1',
          url: 'https://example.com/b2',
          title: 'Bookmark 2',
          tags: [],
          notes: '',
          createdAt: '2026-07-09T00:00:00Z',
          updatedAt: '2026-07-09T00:00:00Z',
          deletedAt: null,
        },
      ],
      childrenOrder: {
        root: ['b1', 'folder1'],
        folder1: ['b2'],
      },
    }

    const exported = exportToHtml(payload)
    expect(exported).toContain('https://example.com/b1')
    expect(exported).toContain('Bookmark 1')
    expect(exported).toContain('Folder 1')
    expect(exported).toContain('https://example.com/b2')
    expect(exported).toContain('Bookmark 2')

    // Parse the exported HTML and verify it yields the same structure
    const reParsed = parseHtmlBookmarks(exported)
    expect(reParsed).toHaveLength(2)
    expect(reParsed[0]).toEqual({
      type: 'bookmark',
      title: 'Bookmark 1',
      url: 'https://example.com/b1',
    })
    expect(reParsed[1].title).toBe('Folder 1')
    if (reParsed[1].type === 'folder') {
      expect(reParsed[1].children).toHaveLength(1)
      expect(reParsed[1].children[0]).toEqual({
        type: 'bookmark',
        title: 'Bookmark 2',
        url: 'https://example.com/b2',
      })
    }
  })

  test('integrates with VaultModel import logic', () => {
    const model = VaultModel.createEmpty('device1')
    const parsed = parseHtmlBookmarks(EXAMPLE_HTML)

    const importIntoModel = (nodes: typeof parsed, parentId: string) => {
      for (const node of nodes) {
        if (node.type === 'bookmark') {
          model.addBookmark({
            url: node.url,
            title: node.title,
            parentFolderId: parentId,
          })
        } else {
          const folder = model.addFolder({
            name: node.title,
            parentId,
          })
          importIntoModel(node.children, folder.id)
        }
      }
    }

    importIntoModel(parsed, model.rootFolderId)

    // Verify model state
    const payload = model.toPayload()
    expect(payload.bookmarks).toHaveLength(3)
    expect(payload.folders).toHaveLength(4) // Root + Folder A + Subfolder B + Folder C (Empty)

    const rootChildren = payload.childrenOrder[model.rootFolderId]
    expect(rootChildren).toHaveLength(3)

    // Verify bookmark url exists
    const bUrls = payload.bookmarks.map((b) => b.url)
    expect(bUrls).toContain('https://example.com/flat')
    expect(bUrls).toContain('https://example.com/a1')
    expect(bUrls).toContain('https://example.com/b1')
  })

  test('parses folders containing A links alongside UL nested elements correctly', () => {
    const html = `<ul>
      <li>
        <a href="#">Folder Link Title</a>
        <ul>
          <li>
            <a href="https://example.com/item">Item</a>
          </li>
        </ul>
      </li>
    </ul>`
    const parsed = parseHtmlBookmarks(html)
    expect(parsed).toHaveLength(1)
    expect(parsed[0].type).toBe('folder')
    expect(parsed[0].title).toBe('Folder Link Title')
    if (parsed[0].type === 'folder') {
      expect(parsed[0].children).toHaveLength(1)
      expect(parsed[0].children[0]).toEqual({
        type: 'bookmark',
        title: 'Item',
        url: 'https://example.com/item',
      })
    }
  })

  test('parses malformed loose folder structures sibling to ULs correctly', () => {
    // Some exported files put a folder's list next to the folder instead of inside it.
    const html = `<ul>
      <li>
        <a href="https://example.com/item1">Bookmark 1</a>
      </li>
      Recently Imported
      <ul>
        <li>
          <a href="https://example.com/item2">Bookmark 2</a>
        </li>
      </ul>
      <li>
        t1
        <ul>
          <li>
            New folder
            <ul>
              <li>
                <a href="https://example.com/item3">Bookmark 3</a>
              </li>
            </ul>
          </li>
        </ul>
      </li>
    </ul>`

    const parsed = parseHtmlBookmarks(html)

    // We expect: Bookmark 1, Recently Imported (Folder), and t1 (Folder)
    expect(parsed).toHaveLength(3)

    // Bookmark 1
    expect(parsed[0]).toEqual({
      type: 'bookmark',
      title: 'Bookmark 1',
      url: 'https://example.com/item1',
    })

    // Recently Imported Folder
    const folder1 = parsed[1]
    expect(folder1.type).toBe('folder')
    expect(folder1.title).toBe('Recently Imported')
    if (folder1.type === 'folder') {
      expect(folder1.children).toHaveLength(1)
      expect(folder1.children[0]).toEqual({
        type: 'bookmark',
        title: 'Bookmark 2',
        url: 'https://example.com/item2',
      })
    }

    // t1 Folder
    const folder2 = parsed[2]
    expect(folder2.type).toBe('folder')
    expect(folder2.title).toBe('t1')
    if (folder2.type === 'folder') {
      expect(folder2.children).toHaveLength(1)
      const subFolder = folder2.children[0]
      expect(subFolder.type).toBe('folder')
      expect(subFolder.title).toBe('New folder')
      if (subFolder.type === 'folder') {
        expect(subFolder.children).toHaveLength(1)
        expect(subFolder.children[0]).toEqual({
          type: 'bookmark',
          title: 'Bookmark 3',
          url: 'https://example.com/item3',
        })
      }
    }
  })
})
