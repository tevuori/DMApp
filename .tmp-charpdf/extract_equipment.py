#!/usr/bin/env python3
"""Temporary extraction helper for the DDB PDF equipment tables."""
import xml.etree.ElementTree as ET
import sys, json
from pathlib import Path

def words_by_y(page):
    rows={}
    for w in page.iter():
        if not w.tag.endswith('word'): continue
        x=float(w.attrib['xMin']); y=float(w.attrib['yMin']); x1=float(w.attrib['xMax']); t=w.text or ''
        rows.setdefault(round(y,1),[]).append({'x':x,'x1':x1,'t':t})
    return rows

def cell_text(parts):
    if not parts: return ''
    return ' '.join(p['t'] for p in sorted(parts,key=lambda p:p['x'])).strip()

def parse_main(page):
    out=[]
    for y,parts in sorted(words_by_y(page).items()):
        if not (528 <= y <= 745): continue
        # left column boundaries, with qty/weight anchored at their standard x positions
        lname=[p for p in parts if 105<=p['x']<272]
        lqty=[p for p in parts if 272<=p['x']<292]
        lweight=[p for p in parts if 292<=p['x']<340]
        rname=[p for p in parts if 345<=p['x']<510]
        rqty=[p for p in parts if 510<=p['x']<532]
        rweight=[p for p in parts if 532<=p['x']<585]
        for col,name,qty,weight in [('L',lname,lqty,lweight),('R',rname,rqty,rweight)]:
            nt=cell_text(name); qt=cell_text(qty); wt=cell_text(weight)
            if nt or qt or wt:
                out.append({'page':0,'y':y,'col':col,'name':nt,'qty':qt,'weight':wt})
    return out

def parse_additional(page):
    out=[]
    for y,parts in sorted(words_by_y(page).items()):
        if not (528 <= y <= 745): continue
        # additional equipment is a single wide column: x38 name, x238 qty, x272 weight
        name=[p for p in parts if 30<=p['x']<236]
        qty=[p for p in parts if 236<=p['x']<260]
        weight=[p for p in parts if 260<=p['x']<300]
        nt=cell_text(name); qt=cell_text(qty); wt=cell_text(weight)
        if nt or qt or wt:
            out.append({'page':0,'y':y,'col':'A','name':nt,'qty':qt,'weight':wt})
    return out

def parse_pdf(path):
    root=ET.parse(path).getroot()
    pages=[e for e in root.iter() if e.tag.endswith('page')]
    rows=[]
    for i,page in enumerate(pages,1):
        for r in parse_main(page):
            r['page']=i; r['section']='main'; rows.append(r)
        for r in parse_additional(page):
            r['page']=i; r['section']='additional'; rows.append(r)
    return rows

for fn in sys.argv[1:]:
    print('\n###',fn)
    rows=parse_pdf(fn)
    for r in rows:
        print(f"p{r['page']} {r['section'][0]}{r['col']} y{r['y']:.1f}\t{r['name']!r}\tqty={r['qty']!r}\twt={r['weight']!r}")
