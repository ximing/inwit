// Only the disposable test package imports these methods and fixture aliases.
  private async exerciseNative(): Promise<void> {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext
    const file = ctx.cacheDir + '/inwit-fixture.md'
    let phase = 'app file'
    try {
      const out = await fs.open(file, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.TRUNC)
      try {
        await fs.write(out.fd, 'Inwit sample')
      } finally { await fs.close(out) }
      const input = await inspect(file)
      if (input.size !== 12 || input.fingerprint.length !== 64 || input.mime !== 'text/markdown') throw new Error('file')
      phase = 'checkpoint'
      const transfer = new LocalTransfer(ctx, 'offline-fixture')
      await transfer.open(file)
      const slice = await transfer.read(6, 6)
      await transfer.close()
      if (new Uint8Array(slice)[0] !== 115) throw new Error('offset')
      await transfer.checkpoint({ documentId: 'offline', uploadId: 'offline', topic: '', file: input, parts: [] })
      const restored = await transfer.restore()
      if (restored?.file.fingerprint !== input.fingerprint) throw new Error('restore')
      await transfer.checkpoint(null)
      if (await transfer.restore()) throw new Error('checkpoint')
      await fs.unlink(file)
      hilog.info(0x0001, 'InwitSmoke', 'PASS file identity, slice and resume checkpoint')
    } catch {
      hilog.error(0x0001, 'InwitSmoke', 'FAIL %{public}s', phase)
    }
    try {
      phase = 'quick draft'
      const book = this.app.book
      if (!book) throw new Error('draft book')
      await book.saveQuick({ text: '测试草稿', mode: 0, topic: '' })
      await book.saveQuick({ text: '保留问号？', mode: 1, topic: 't' })
      const note = await book.quick()
      if (note?.text !== '保留问号？' || note.mode !== 1 || note.topic !== 't') throw new Error('draft read')
      await book.saveQuick({ text: '', mode: 0, topic: '' })
      if (await book.quick()) throw new Error('draft clear')
      hilog.info(0x0001, 'InwitSmoke', 'PASS quick draft write, replace, read and erase')
    } catch {
      hilog.error(0x0001, 'InwitSmoke', 'FAIL %{public}s', phase)
    }
    try {
      phase = 'secure save'
      await storeSession('synthetic-1')
      await storeSession('synthetic-2')
      phase = 'secure read'
      if (await savedSession() !== 'synthetic-2') throw new Error('store')
      phase = 'secure erase'
      await eraseSession()
      if (await savedSession() !== '') throw new Error('erase')
      hilog.info(0x0001, 'InwitSmoke', 'PASS vault write, replace, read and erase')
    } catch {
      hilog.error(0x0001, 'InwitSmoke', 'FAIL %{public}s', phase)
    }
    try {
      const restored = this.theme === 'dark'
      await saveAppearance(ctx, restored ? 'system' : 'dark')
      if (restored) hilog.info(0x0001, 'InwitSmoke', 'PASS cold launch restored theme')
      else hilog.info(0x0001, 'InwitSmoke', 'PASS saved theme for cold launch')
    } catch {
      hilog.error(0x0001, 'InwitSmoke', 'FAIL theme')
    }
    this.app.open('reader', 'pdf-sample')
  }

  private async exercisePdf(): Promise<void> {
    let phase = 'PDF loading'
    try {
      for (let i = 0; i < 35; i++) {
        if (this.closed) return
        await new Promise<void>(resolve => setTimeout(resolve, 200))
        if (this.webError) throw new Error('PDF')
        if (this.pageCount !== 2) continue
        phase = 'PDF text layer'
        const ready = await this.controller.runJavaScript(
          'document.body.innerText.includes("Inwit sample")||document.body.textContent.includes("Inwit sample")')
        if (ready !== 'true') continue
        phase = 'PDF highlight'
        await this.controller.runJavaScript(
          'window.__pdfViewer.paint([{id:"highlight",kind:"highlight",pageIndex:0,quads:[[0.1,0.1,0.4,0.2]]}]);true')
        await new Promise<void>(resolve => setTimeout(resolve, 160))
        const mark = await this.controller.runJavaScript('document.querySelector(".mark.highlight")!==null')
        if (mark !== 'true') throw new Error('paint')
        phase = 'PDF page'
        this.go(1)
        await new Promise<void>(resolve => setTimeout(resolve, 800))
        if (this.currentPage !== 1) throw new Error('go')
        hilog.info(0x0001, 'InwitSmoke', 'PASS PDF render, text, highlight and page jump')
        if (this.app.top === this.frame.key) {
          this.app.finish(this.frame.key)
          if (this.app.frames.length === 1 && this.app.frames[0].id === 'doc-1') this.app.pop()
        }
        return
      }
      throw new Error('timeout')
    } catch {
      hilog.error(0x0001, 'InwitSmoke', 'FAIL %{public}s', phase)
    }
  }
