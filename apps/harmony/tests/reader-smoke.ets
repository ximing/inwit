// Only injected by device.py into the network-free fixture in a temporary directory.
  private async exerciseReader(): Promise<void> {
    if (this.pdf) { await this.exercisePdf(); return }
    if (this.closed || this.doc?.id !== 'doc-1') return
    let phase = 'initial'
    try {
      const marker = 'InwitHarmony'
      this.edit()
      await new Promise<void>(resolve => setTimeout(resolve, 220))
      phase = 'insert'
      const inserted = await this.controller.runJavaScript(
        'document.querySelector(".ProseMirror").focus();document.execCommand("insertText",false,"InwitHarmony")')
      if (inserted !== 'true') throw new Error('input')
      phase = 'snapshot'
      const pm = await this.port.snapshot((script: string) => this.run(script))
      if (!JSON.stringify(pm).includes(marker)) throw new Error('bridge')
      if (!this.dirty) throw new Error('change')
      phase = 'save'
      await this.save(true)
      await new Promise<void>(resolve => setTimeout(resolve, 460))
      const persisted = await getDocument('doc-1')
      if (!JSON.stringify(persisted.contentJson).includes(marker)) {
        phase = 'patch, dirty=' + this.dirty + ', changed=' + this.changed + ', saving=' + this.saving +
          ', version=' + this.snapshotVersion + ', error=' + (this.saveError || 'none').slice(0, 140)
        throw new Error('save')
      }
      if (this.editing) {
        phase = 'edit mode not closed ' + this.saveError.slice(0, 140) + ' v' + this.snapshotVersion
        throw new Error('ui')
      }
      phase = 'reload'
      const reload = await this.port.snapshot((script: string) => this.run(script))
      if (!JSON.stringify(reload).includes(marker)) throw new Error('reopen')
      hilog.info(0x0001, 'InwitSmoke', 'PASS local document, edit, snapshot, PUT, reload')
    } catch {
      hilog.error(0x0001, 'InwitSmoke', 'FAIL %{public}s', phase)
    }
    await this.exerciseNative()
  }
