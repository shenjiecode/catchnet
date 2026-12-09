"""Reproducible display derivatives; never overwrite the four supplied PNG originals.
Requires Pillow (developer asset task only, not runtime/build).
A one-pixel inward trim removes the hard-cut fringe; Lanczos supplies scale antialiasing.
"""
from pathlib import Path
from PIL import Image, ImageFilter

root = Path(__file__).resolve().parents[1] / 'public/brand/assistant'
for name in ('avatar', 'thinking', 'welcome', 'guidance'):
    image = Image.open(root / f'{name}.png').convert('RGBA')
    alpha = image.getchannel('A').filter(ImageFilter.MinFilter(3))
    image.putalpha(alpha)
    if name == 'avatar':
        image = image.crop((150, 35, 1940, 1825))
        size = (512, 512)
    else:
        size = (576, 768)
    image = image.resize(size, Image.Resampling.LANCZOS)
    image.save(root / f'{name}-ui.webp', quality=92, method=6)
    print(f'{name}-ui.webp: {image.width}×{image.height}, {len(image.getchannel("A").getcolors(256) or [])} alpha values')
