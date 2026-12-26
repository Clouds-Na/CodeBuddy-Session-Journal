from pathlib import Path
import json
from zipfile import ZipFile, ZIP_DEFLATED
from xml.etree import ElementTree as ET

root = Path(__file__).resolve().parent
p = json.loads((root/'package.json').read_text(encoding='utf8'))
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
out = root/'releases'/f'{name}-{version}.vsix'
out.parent.mkdir(exist_ok=True)
with ZipFile(out,'w',ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml',types)
    z.writestr('extension.vsixmanifest',manifest)
    z.write(root/'LICENSE','extension/LICENSE.txt')
    for file in ['package.json','README.md','src/extension.js','src/journal.js','src/view.js','src/auto.js','src/increment.js','src/state.js','src/check.js','src/repair.js','src/session.js','src/status.js','src/export.js']:
        z.write(root/file,'extension/'+file)
with ZipFile(out) as z:
    assert z.testzip() is None
    for file in ['extension.vsixmanifest','[Content_Types].xml']:
        ET.fromstring(z.read(file))
    assert 'extension/'+p['main'].removeprefix('./') in z.namelist()
print(out, out.stat().st_size)
