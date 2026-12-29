"""Build + verify the separate Inwit developer HAP. Does not upload or install."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import ssl
import subprocess
import tempfile
import time
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = 'plus.aimo.inwit.test'
SDK = Path(os.environ.get('DEVECO_CLI_CLT_PATH') or os.environ.get('HARMONY_CLI_26') or
           Path.home() / 'harmony-cli-26/command-line-tools')
TOOLS = SDK / 'sdk/default/openharmony/toolchains'
JAVA = Path(os.environ.get('JAVA_HOME', '/Applications/DevEco-Studio.app/Contents/jbr/Contents/Home')) / 'bin/java'
KEYS = Path(os.environ.get('INWIT_SIGN_DIR', Path.home() / '.config/aimo/harmony-debug'))


def require(ok, why):
    if not ok:
        raise RuntimeError(why)


def signer(work, action, *args):
    # Java's argument file is supplied through a pipe. Secrets stay off argv and disk.
    params = ['-jar', TOOLS / 'lib/hap-sign-tool.jar', action, *args]
    data = ''.join(json.dumps(str(arg), ensure_ascii=False) + '\n' for arg in params)
    result = subprocess.run([JAVA, '@/dev/stdin'], input=data.encode(), cwd=work,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    require(result.returncode == 0 and (action + ' success').encode() in result.stdout,
            action + ' failed, check signing inputs')


def certificates(file):
    return {ssl.PEM_cert_to_DER_cert(pem) for pem in re.findall(
        r'-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----', file.read_text(), re.S)}


def check_identity(work, target, profile, chain):
    verified = work / 'verified.json'
    signer(work, 'verify-profile', '-inFile', profile, '-outFile', verified)
    report = json.loads(verified.read_bytes())
    data = report['content']
    app = data['bundle-info']
    require(report['verifiedPassed'] and data['type'] == 'debug' and app['bundle-name'] == BUNDLE,
            'Wrong profile, use an Inwit device debug profile')
    validity = data['validity']
    require(validity['not-before'] <= time.time() < validity['not-after'], 'Expired profile')
    leaf = ssl.PEM_cert_to_DER_cert(app['development-certificate'])
    require(leaf in certificates(chain), 'Signer certificate mismatch')
    devices = [d.lower() for d in data['debug-info']['device-ids']]
    require(devices, 'No registered devices')
    if target:
        result = subprocess.check_output([TOOLS / 'hdc', '-t', target, 'shell', 'bm', 'get', '-u'],
                                         text=True, timeout=15)
        ids = re.findall(r'(?im)^\s*([a-f0-9]{64})\s*$', result)
        require(len(ids) == 1 and ids[0].lower() in devices, 'Selected device not in profile')
    return leaf


def copy_project(dest):
    subprocess.run(['node', 'scripts/prepare.mjs'], cwd=ROOT, check=True)
    for name in ('entry/src', 'AppScope', 'hvigor', 'entry/obfuscation-rules.txt', 'entry/oh-package.json5',
                 'entry/build-profile.json5', 'entry/hvigorfile.ts', 'build-profile.json5', 'oh-package.json5',
                 'hvigorfile.ts', 'scripts/build.sh'):
        src, dst = ROOT / name, dest / name
        dst.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, dst)
        else:
            shutil.copy2(src, dst)


def offline_reader(work):
    # A disposable device fixture, without network permission or stored credentials.
    module_path = work / 'entry/src/main/module.json5'
    module = json.loads(module_path.read_text())
    module['module'].pop('requestPermissions')
    module_path.write_text(json.dumps(module))
    ets = work / 'entry/src/main/ets'
    (ets / 'core/Platform.ets').write_text(
        (ROOT / 'tests/preview.ets').read_text().replace('PREVIEW_SCREEN', 'reader'))
    # The disposable fixture cannot access the application's account or theme.
    vault = ets / 'core/Vault.ets'
    require('inwit.harmony.session' in vault.read_text(), 'Check fixture alias')
    vault.write_text(vault.read_text().replace('inwit.harmony.session', 'inwit.fixture.session'))
    drafts = ets / 'core/Drafts.ts'
    require('inwit-draft-v1-' in drafts.read_text(), 'Check draft fixture namespace')
    drafts.write_text(drafts.read_text().replace('inwit-draft-v1-', 'inwit-fixture-draft-v1-'))
    for name in ('entryability/EntryAbility.ets', 'core/Appearance.ets'):
        path = ets / name
        path.write_text(path.read_text().replace("name: 'inwit'", "name: 'inwit-fixture'"))
    sample = subprocess.check_output(['node', '--input-type=module', '-e',
                                      "import {sample} from './tests/sample.mjs'; console.log(sample())"],
                                     cwd=ROOT, text=True).strip()
    media = ets / 'core/Media.ets'
    source, count = re.subn(r'(export async function putBytes\([^\n]+\{)\n.*?\n\}',
                            lambda match: match.group(1) + "\n  throw new Error('Offline fixture')\n}",
                            media.read_text(), flags=re.S)
    require(count == 1 and 'rcp.' not in source, 'Check offline upload isolation')
    media.write_text(source.replace("import { rcp } from '@kit.RemoteCommunicationKit'\n", ''))
    engine = ets / 'core/Engine.ts'
    require(sample.startswith('data:application/pdf;base64,') and 'pdfOpenInjection(url)' in engine.read_text(),
            'Check PDF fixture')
    engine.write_text(engine.read_text().replace('pdfOpenInjection(url)', 'pdfOpenInjection(' + json.dumps(sample) + ')'))
    reader = ets / 'pages/Reader.ets'
    marker = '  private locate(): void {'
    fixture = (ROOT / 'tests/reader-smoke.ets').read_text() + '\n  ' + (ROOT / 'tests/native-smoke.ets').read_text()
    source = reader.read_text()
    require(source.count(marker) == 1 and source.count('this.ready = true') == 1, 'Check reader fixture')
    source = source.replace(marker, fixture + '\n' + marker).replace(
        'this.ready = true', 'this.ready = true\n      setTimeout(() => this.exerciseReader(), 300)')
    reader.write_text("""import { hilog } from '@kit.PerformanceAnalysisKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { savedSession, eraseSession, storeSession } from '../core/Vault'
import { saveAppearance } from '../core/Appearance'
import { inspect, LocalTransfer } from '../core/Media'
""" + source)
    index = ets / 'pages/Index.ets'
    start = 'this.app.enter(await restoreAccount())'
    require(index.read_text().count(start) == 1, 'Check fixture entrypoint')
    index.write_text(index.read_text().replace(start, start + "\n      this.app.open('reader', 'doc-1')"))


def build(work, target, offline=False):
    profile = KEYS / ('device-test/' + BUNDLE + '.p7b')
    chain = KEYS / 'aimo-debug-chain.cer'
    leaf = check_identity(work, target, profile, chain)
    copy_project(work)
    config = work / 'AppScope/app.json5'
    manifest = json.loads(config.read_text())
    require(manifest['app']['bundleName'] == 'plus.aimo.inwit', 'Unexpected source identity')
    manifest['app']['bundleName'] = BUNDLE
    if offline:
        offline_reader(work)
        manifest['app']['versionCode'] -= 1
        manifest['app']['versionName'] += '-offline'
    config.write_text(json.dumps(manifest))
    subprocess.run(['bash', 'scripts/build.sh', 'debug'], cwd=work, check=True)
    hap = work / 'entry/build/default/outputs/default/entry-default-unsigned.hap'
    output = work / 'Inwit-signed.hap'
    with ZipFile(hap) as z:
        contents = json.loads(z.read('module.json'))
        app = contents['app']
        permissions = {p['name'] for p in contents['module'].get('requestPermissions', [])}
        expected = set() if offline else {'ohos.permission.INTERNET'}
        require(permissions == expected, 'Unexpected permissions')
        code = z.read('ets/modules.abc')
        require((b'InwitSmoke' in code) == offline and (b'InwitHarmony' in code) == offline,
                'Test fixture and package variant do not match')
        require(offline or b'https://inwit.aimo.plus' in code, 'Missing service configuration')
        for name in z.namelist():
            require(not name.endswith(('.p7b', '.p12', '.pem', '.jks', '.cer', '.env')), 'Unexpected key material')
        require(app['bundleName'] == BUNDLE and app['debug'] and app['versionCode'] == manifest['app']['versionCode'],
                'Refusing to sign unexpected application')
    secret = (KEYS / '.p12-pass').read_text().rstrip('\r\n')
    signer(work, 'sign-app', '-mode', 'localSign', '-keyAlias', 'aimo-debug',
           '-keystoreFile', KEYS / 'aimo-debug.p12', '-keystorePwd', secret, '-keyPwd', secret,
           '-signAlg', 'SHA256withECDSA', '-appCertFile', chain, '-profileFile', profile,
           '-inFile', hap, '-outFile', output, '-compatibleVersion', app['minAPIVersion'], '-signCode', 1)
    cert, embedded = work / 'signed.cer', work / 'signed.p7b'
    signer(work, 'verify-app', '-inFile', output, '-outCertChain', cert, '-outProfile', embedded)
    require(leaf in certificates(cert) and profile.read_bytes() == embedded.read_bytes(), 'Signer changed')
    with ZipFile(hap) as src, ZipFile(output) as dest:
        require(not dest.testzip() and not (set(dest.namelist()) - set(src.namelist()) - {'.pages.info'})
                and all(src.read(item) == dest.read(item) for item in src.namelist()), 'HAP payload mismatch')
    product = ROOT / 'build/device' / ('Inwit-offline-signed.hap' if offline else 'Inwit-test-signed.hap')
    product.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(output, product)
    print('Verified device profile, signature and payload:', product)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target', help='verify USB device against the profile')
    parser.add_argument('--offline-reader', action='store_true', help='build the separate, network-free reader fixture')
    args = parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix='inwit-device-') as directory:
        build(Path(directory), args.target, args.offline_reader)
