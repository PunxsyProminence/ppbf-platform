# usage: python -I checkp1.py <main copy of apps/web/seed-data> templates.csv items.csv
# The pilot checks (checkweeks.py) plus what Phase 1 needs: live rounds carry no minutes, each note has its five parts.
import csv,sys,collections,re,json
sys.stdout.reconfigure(encoding='utf-8'); csv.field_size_limit(10**9)
S,TF,IF=sys.argv[1:4]
R=lambda f:list(csv.DictReader(open(f,encoding='utf-8-sig',newline='')))
lib={r['drill_id']:r for r in R(S+'/drill-library/seed_drill_library.csv')}
cur={k for k,r in lib.items() if not r['superseded_at'] and r['active'].lower()=='true'}
sc=collections.defaultdict(set)
for r in R(S+'/drill-library/seed_drill_scale_levels.csv'): sc[r['drill_id']].add(r['scale_level'])
old={r['template_id']:r for r in R(S+'/workout-templates/seed_workout_templates.csv')}
oldi=collections.defaultdict(list)
for r in R(S+'/workout-templates/seed_workout_template_items.csv'): oldi[r['template_id']].append(r)
T=R(TF); I=R(IF); bad=[]
TH='template_id,name,session_type,difficulty,age_band,duration_minutes,intent,coach_notes'
IH='template_id,ordinal,block,drill_id,duration_minutes,rep_count,contact_level,coach_note,scale_level'
for f,h in ((TF,TH),(IF,IH)):
    if open(f,encoding='utf-8-sig').readline().strip()!=h: bad.append('header differs from the pilot drafts: '+f)
LIVE={'wtp_040289603033b6':30,'wtp_f76a229c0ca26a':18}          # minutes left to the coach: source block 30; remainder of the 90
INSIDE={('wtp_c2c4bec001a56b','drl_4845ed05215e9b')}              # D-OQ57: inside the cool-down's 10 minutes
for t in T:
    tid=t['template_id']; o=old.get(tid)
    if not o or o['superseded_at']: bad.append(tid+' not a current workout'); continue
    for k in ('name','session_type','difficulty','age_band','duration_minutes'):
        if t[k]!=o[k]: bad.append(f'{tid} {k}: {t[k]!r} was {o[k]!r}')
    if not t['coach_notes'].startswith('AI draft — coach to edit.'): bad.append(tid+' coach_notes marker')
    for w in ('Weeks:','Scenario B','Scenario C'):
        if w not in t['coach_notes']: bad.append(f'{tid} coach_notes lacks {w!r}')
    if t['intent'].strip()==o['intent'].strip() or len(t['intent'])<60: bad.append(tid+' intent not rewritten')
    its=[i for i in I if i['template_id']==tid]
    if [int(i['ordinal']) for i in its]!=list(range(1,len(its)+1)): bad.append(tid+' ordinals')
    s=sum(int(i['duration_minutes'] or 0) for i in its); want=int(t['duration_minutes'])-LIVE.get(tid,0)
    if s!=want: bad.append(f'{tid} planned minutes {s}, want {want}')
    live=[i for i in its if i['contact_level'] not in ('none','light_technical')]
    if bool(live)!=(tid in LIVE): bad.append(tid+' live steps '+str(len(live)))
    lost={i['drill_id'] for i in oldi[tid] if i['drill_id']}-{i['drill_id'] for i in its}
    if lost: bad.append(tid+' dropped '+str(lost))
    d=collections.Counter(i['drill_id'] for i in its); bad+=[f'{tid} drill twice {k}' for k,c in d.items() if c>1]
    print(f"{t['name'].split('— ')[-1][:62]:<62} steps {len(its):>2} planned {s} of {t['duration_minutes']}"+(f", {LIVE[tid]} left to the coach" if tid in LIVE else ''))
for i in I:
    d=i['drill_id']; w=f"{i['template_id']} step {i['ordinal']}"; n=i['coach_note']
    if i['template_id'] not in {t['template_id'] for t in T}: bad.append(w+' unknown workout')
    if d not in cur: bad.append(w+' not a current drill '+d); continue
    c=i['contact_level']
    if c!=lib[d]['contact_level']: bad.append(f"{w} contact {c} but the drill is {lib[d]['contact_level']}")
    if i['scale_level'] not in sc[d]: bad.append(f"{w} no level {i['scale_level']!r} on {d}")
    if i['rep_count']: bad.append(w+' rep_count set')
    if c not in ('none','light_technical'):
        if i['duration_minutes']: bad.append(w+' live step has minutes (OD-2026-11-17-002)')
        if 'information only' not in n: bad.append(w+' live step does not label its numbers as information only')
    elif not i['duration_minutes'].isdigit() and (i['template_id'],d) not in INSIDE: bad.append(w+' no minutes')
    pos=[n.find(p) for p in ('Athlete:','Watch:','Easier:','Harder:')]
    if -1 in pos or pos!=sorted(pos) or pos[0]<8: bad.append(w+' note parts '+str(pos))
    if len(n)>560: bad.append(f'{w} note {len(n)} characters')
norm=lambda s:re.sub(r'\W+',' ',s.lower()).strip()
bad+=['same note twice: '+k[:60] for k,c in collections.Counter(norm(i['coach_note']) for i in I).items() if c>1]
sent=collections.defaultdict(set)
for i in I:
    for s in re.split(r'(?<=[.!?])\s+|(?:Athlete|Watch|Easier|Harder):',i['coach_note']):
        if len(norm(s).split())>=6: sent[norm(s)].add(i['template_id']+i['ordinal'])
bad+=[f'same sentence on {len(v)} steps: {k[:70]}' for k,v in sent.items() if len(v)>1]
txt=' '.join([t['intent']+' '+t['coach_notes'] for t in T]+[i['coach_note'] for i in I])
for p in ('concussion','medical advice','consult','physician','doctor'):
    if p in txt.lower(): bad.append('added warning word: '+p)
for m in set(re.findall(r'“([^”]+)”|"([^"]+)"',' '.join(t['coach_notes'] for t in T))):
    m=m[0] or m[1]
    if m and m not in {r['name'] for r in lib.values()}: print('  note: quoted name is not a drill name:',m)
if re.search(r'drl_|wtp_|OD-20',txt): bad.append('an id is visible in coach text')
print('workouts',len(T),'steps',len(I),'| every step linked',all(i['drill_id'] for i in I)); print('FAILS',len(bad)); [print(' ',b) for b in bad]
