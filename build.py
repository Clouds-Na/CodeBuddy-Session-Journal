from pathlib import Path
import json
import argparse
import re
from zipfile import ZipFile, ZIP_DEFLATED
from xml.etree import ElementTree as ET

root = Path(__file__).resolve().parent
p = json.loads((root/'package.json').read_text(encoding='utf8'))
parser = argparse.ArgumentParser(description="Build a local or release VSIX")
parser.add_argument('--release-version', metavar='X.Y.Z', help='Override version only inside the public VSIX')
release = parser.parse_args().release_version
if release is not None:
    if not re.fullmatch(r'(?:0|[1-9][0-9]*)(?:[.](?:0|[1-9][0-9]*)){2}', release):
        parser.error('Expected a numeric release version X.Y.Z without a v prefix')
    p['version'] = release
name, version = p['name'], p['version']
manifest = f'''<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
<Metadata>
<Identity Language="zh-CN" Id="{name}" Version="{version}" Publisher="{p['publisher']}"/>
<DisplayName>{p['displayName']}</DisplayName>
<Description xml:space="preserve">{p['description']}</Description>
<Categories>Other</Categories>
<License>extension/LICENSE.txt</License>
<Properties>
<Property Id="Microsoft.VisualStudio.Code.Engine" Value="{p['engines']['vscode']}"/>
<Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui"/>
</Properties>
</Metadata>
<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
<Dependencies/>
<Assets>
<Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
<Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
<Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/>
</Assets></PackageManifest>'''
types = '''<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="vsixmanifest" ContentType="text/xml"/>
<Default Extension="js" ContentType="application/javascript"/>
<Default Extension="json" ContentType="application/json"/>
<Default Extension="txt" ContentType="text/plain"/>
<Default Extension="md" ContentType="text/markdown"/>
</Types>'''
destination = root/'releases'
if release:
    destination = destination/'github'
out = destination/f'{name}-{version}.vsix'
out.parent.mkdir(parents=True,exist_ok=True)
with ZipFile(out,'w',ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml',types)
    z.writestr('extension.vsixmanifest',manifest)
    z.write(root/'LICENSE','extension/LICENSE.txt')
    for file in ['package.json','README.md','src/extension.js','src/journal.js','src/view.js','src/auto.js','src/increment.js','src/state.js','src/check.js','src/repair.js','src/session.js','src/status.js','src/export.js','src/fork.js','src/projectUsage.js','src/projectView.js','src/history.js','src/identity.js']:
        if release and file=='package.json':
            z.writestr('extension/package.json',json.dumps(p,ensure_ascii=False,indent=2)+'\n')
        else:
            z.write(root/file,'extension/'+file)
with ZipFile(out) as z:
    assert z.testzip() is None
    for file in ['extension.vsixmanifest','[Content_Types].xml']:
        ET.fromstring(z.read(file))
    assert json.loads(z.read('extension/package.json')) == p
    assert ET.fromstring(z.read('extension.vsixmanifest')).find('.//{*}Identity').get('Version') == version
    assert 'extension/'+p['main'].removeprefix('./') in z.namelist()
print(out.relative_to(root), out.stat().st_size)
