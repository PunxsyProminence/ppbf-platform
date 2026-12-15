# usage: python -I -B check48.py <seed-data folder at main>   run from how-it-was-made.
# Checks the 12 weekly workouts of the 48-Session Fully Scripted Youth Coaching Manual, its 48 plan days and y48-SHEET.md. Prints FAILS n, and exits 1 when n is above 0 (exit 0 only on zero faults).
# Round 1 (2026-12-15) adds C1-C6 from Y48-CHECK-1.md and C7-C10 from Y48-RULINGS-1.md; each is tagged [Cn] in its failure text.
import csv,sys,collections,re
sys.stdout.reconfigure(encoding='utf-8'); csv.field_size_limit(10**9)
S=sys.argv[1]; D='../'; bad=[]
P='48-Session Fully Scripted Youth Coaching Manual — '; TR='trk_c517c15740fb41'
def R(f):
    with open(f,encoding='utf-8-sig',newline='') as h: return list(csv.DictReader(h))
lib={r['drill_id']:r for r in R(S+'/drill-library/seed_drill_library.csv')}
cur={k for k,r in lib.items() if not r['superseded_at'] and r['active'].lower()=='true'}
sc=collections.defaultdict(dict)
for r in R(S+'/drill-library/seed_drill_scale_levels.csv'): sc[r['drill_id']][r['scale_level']]=r
old={r['template_id']:r for r in R(S+'/workout-templates/seed_workout_templates.csv')}
oldit=collections.defaultdict(list)
for r in R(S+'/workout-templates/seed_workout_template_items.csv'): oldit[r['template_id']].append(r)
T=R(D+'y48-templates-DRAFT.csv'); I=R(D+'y48-items-DRAFT.csv'); MAP=R(D+'y48-plan-days-DRAFT.csv')
with open(D+'y48-SHEET.md',encoding='utf-8') as h: SHEET=h.read()
if list(T[0].keys())!=list(R(D+'first90-A-templates-DRAFT.csv')[0].keys()): bad.append('template columns differ from first90-A')
if list(I[0].keys())!=list(R(D+'first90-A-items-DRAFT.csv')[0].keys()): bad.append('item columns differ from first90-A')
if list(MAP[0].keys())!=list(R(D+'first90-plan-days-DRAFT.csv')[0].keys()): bad.append('plan-day columns differ from first90')
PH={1:'wtp_43c793b8f90e77',2:'wtp_ed57bea28de0f7',3:'wtp_d861f584584788'}
# the manual's 14 lines per phase are the 14 drills of the phase template on main, in its order
LINES={p:[i['drill_id'] for i in sorted(oldit[t],key=lambda i:int(i['ordinal']))] for p,t in PH.items()}
OLDBLK={p:[i['block'] for i in sorted(oldit[t],key=lambda i:int(i['ordinal']))] for p,t in PH.items()}
K=dict(ROPE='dce3452a913583',MOB='40f93d01bd4b69',STANCE='79538b5ffad0d9',JAB='73fdc4c1546d8f',ONETWO='4803fcc892043a',PIVOT='bbf178262859b4',
 AR1='2bd1d0742ece8d',AR2='8c42877a38946f',AR3='5927f2f35347c2',SPB='6396e76abea2e0',CFW='ba386c3e7d41e1',DISC='0ef91e6a066df9',BREATH='0967cc300cfc5e',LIFE='1e56dfc77428eb',
 SLIP='1e5bca7ee0270c',OTT='1018aaf93ab01e',CONE='e27266e197f9b4',PAC='3f49ec223f945f',PB4='4df0b9ab4b632c',FRS='1508f028c4ce4e',COMP='4cc1133e4158e8',
 SIM='d822a0557f8882',DEF='b97cc0357410f4',LAYER='72ef6e618606cf',BRC='b0963dc04e4e4b',CB5='273f6b1e785e96',REST='7c236b9eb91129',CONF='b6903e7c2c7291')
K={k:'drl_'+v for k,v in K.items()}; KEY={v:k for k,v in K.items()}
FRS=K['FRS']
for p in PH:
    if len(LINES[p])!=14 or any(not d for d in LINES[p]): bad.append(f'phase {p} template on main does not have 14 linked lines')
BT={'warmup':8,'technical':12,'applied_rounds':15,'conditioning':15,'character_integration':10}
ORDER=list(BT)
wk={}; its=collections.defaultdict(list)
for i in I: its[i['template_id']].append(i)
# ---- ids, names, the manual's own focus and coaching lines (C6 / checker item 16)
if len(T)!=12: bad.append(f'{len(T)} workouts, want 12')
for n,t in enumerate(T,1):
    tid=t['template_id']; wk[n]=t; ph=(n-1)//4+1
    want_id=PH[ph] if n in (1,5,9) else f'NEW-y48-week-{n}'
    if tid!=want_id: bad.append(f'week {n} id {tid}, want {want_id}')
    if t['name']!=f'{P}Week {n}, Monday to Thursday': bad.append(f'week {n} name {t["name"]!r}')
    ref=old[PH[ph]]
    if ref['superseded_at'] or ref['active'].lower()!='true': bad.append(PH[ph]+' is not a current workout on main')
    for k in ('session_type','difficulty','age_band','duration_minutes'):
        if t[k]!=ref[k]: bad.append(f'week {n} {k} {t[k]!r}, the phase template has {ref[k]!r}')
    if tid.startswith('NEW-') and (tid in old or t['name'] in {r['name'] for r in old.values()}): bad.append(tid+' id or name already on main')
    if not t['coach_notes'].startswith('AI draft — coach to edit.'): bad.append(f'week {n} coach_notes marker')
    if len(t['coach_notes'])>1500: bad.append(f'week {n} coach_notes {len(t["coach_notes"])} characters')
    if not t['intent'].startswith(ref['intent']+'. '): bad.append(f'week {n} intent does not open with the manual focus line of its phase')
    if not t['coach_notes'].startswith(f'AI draft — coach to edit. Manual, this phase: {ref["intent"]}. {ref["coach_notes"]} '): bad.append(f'week {n} coach notes do not carry the manual focus and coaching lines of its phase')
    if not re.search(r'four sessions|third and fourth sessions|sessions one and three|alternate sessions|first and third sessions',t['coach_notes']): bad.append(f'week {n} notes have no line on what changes across the four sessions')
# ---- clocks; text in brackets belongs to another step and is not counted
DUR=r'(\d+) min(?: (\d+) s)?|(\d+) s\b'
def sec(txt):
    m=re.fullmatch(r'(\d+) min(?: (\d+) s)?|(\d+) s',txt.strip())
    return int(m.group(1) or 0)*60+int(m.group(2) or 0)+int(m.group(3) or 0)
DS=r'\d+ min(?: \d+ s)?|\d+ s'
GRP=re.compile(rf'(\d+) x ({DS})([^,=]*?)(?: with ({DS})([^,=]*?))? = ({DS})')
WORK=re.compile(r'burst|footwork|follow-my-hand|shape round|fourth round'); NOTWORK=re.compile(r'rest|recover|walk')
def tsum(txt): return sum(sec(x.group(0)) for x in re.finditer(DUR,GRP.sub(lambda g:' '+g.group(6)+' ',txt)))
def clock(n,i):
    """returns dict(groups, work, manual, lead, tail) for the step; records failures"""
    w=f"week {n} step {i['ordinal']}"; note=i['coach_note']; k=note[len('Clock: '):note.find(' Athlete:')]
    m=re.search(r', total (\d+)\.$',k)
    if not m: bad.append(w+' clock has no total'); return None
    if int(m.group(1))!=int(i['duration_minutes']): bad.append(f'{w} clock total {m.group(1)}, step {i["duration_minutes"]}')
    body=re.sub(r'\([^)]*\)','',k[:m.start()]); groups=[]; work=0; lead=tail=None
    for g in GRP.finditer(body):
        N,d,lab,r,lab2,tot=g.groups(); q=int(N)*sec(d)+(int(N)-1)*(sec(r) if r else 0)
        if q!=sec(tot): bad.append(f'{w} clock: {N} x {d} with {r} is {q} s, written {tot}')
        if WORK.search(lab) and not NOTWORK.search(lab): work+=int(N)*sec(d)
        if r and WORK.search(lab2) and not NOTWORK.search(lab2): work+=(int(N)-1)*sec(r)
        groups.append((int(N),sec(d),lab.strip(),sec(r) if r else 0,(lab2 or '').strip()))
        if 'round' in lab and lead is None: lead=tsum(body[:g.start()]); tail=tsum(body[g.end():])
    got=tsum(body)
    if got!=int(i['duration_minutes'])*60: bad.append(f'{w} clock pieces add to {got} s, the step is {i["duration_minutes"]} min: {body[:80]}')
    return dict(groups=groups,work=work,lead=lead,tail=tail)
# ---- what Easier and Harder must say, by drill (C3): Easier at the drill's level A, Harder toward level C
EASY=dict(ROPE=r'rhythm|no rope|stages|one hand',MOB=r'small',STANCE=r'show|copy',JAB=r'slow',ONETWO=r'freez',PIVOT=r'no punch|alone|on its own',
 AR1=r'call',AR2=r'step back|straight back',AR3=r'slow|one call',SPB=r'steady',PB4=r'steady',CB5=r'steady',CFW=r'hold',FRS=r'steady',
 DISC=r'you (give|tell|say|describe)',COMP=r'you (give|tell|say|describe)',CONF=r'you (give|tell|say|describe)',BREATH=r'in for 3',LIFE=r'you (make|give|say) the link|you link|link comes from you',
 SLIP=r'slips? only|no punch',OTT=r'freez|one punch',CONE=r'walk',PAC=r'freez|alone|on its own|separate',SIM=r'three rounds',DEF=r'no counter',LAYER=r'fresh',BRC=r'aloud',REST=r'last 10|countdown from 10')
HARD=dict(ROPE=r'high[- ]knee',MOB=r'full|stance|one foot',STANCE=r'step|feint',JAB=r'call',ONETWO=r'one action|one 1-2|step',PIVOT=r'call',
 AR1=r'choose|own',AR2=r'call|choose|choice',AR3=r'call',SPB=r'call',PB4=r'call',CB5=r'call',CFW=r'call|late|again',FRS=r'call|full pace',
 DISC=r'athlete|they give',COMP=r'athlete|they give',CONF=r'athlete|they give',LIFE=r'athlete|they give',BREATH=r'own|themselves|silently',
 SLIP=r'call',OTT=r'one chain|call',CONE=r'signal|late|only when',PAC=r'flows|call',SIM=r'fourth|fifth|call',DEF=r'chang|random',LAYER=r'call',BRC=r'themselves|own|no reminder',REST=r'without a call|own time|round timer|no call')
REDUCE=r'half|only|first|slow|walk|small|one |alone|on its own|steady|shorter|fewer|cop(y|ies)'
CHAR={'DISC','COMP','CONF','LIFE'}
LEADJOB=r'\blead(s)? (a|the|their) (partner|group|count|routine)|partner|help(s)? a younger|from the front|call(s)? the parts'
# ---- steps
NOTE=('Clock:','Athlete:','Watch:','Easier:','Harder:')
work={}; plan={}; C={}
for n,t in wk.items():
    ph=(n-1)//4+1; L=its[t['template_id']]
    want=[d for d in LINES[ph] if not (d==FRS and n in (5,6))]
    if [i['drill_id'] for i in L]!=want: bad.append(f'week {n} drills are not the phase lines in manual order: {[i["drill_id"] for i in L]}')
    if [i['block'] for i in L]!=[b for d,b in zip(LINES[ph],OLDBLK[ph]) if not (d==FRS and n in (5,6))]: bad.append(f'week {n} blocks differ from the phase template')
    if [i['ordinal'] for i in L]!=[str(k+1) for k in range(len(L))]: bad.append(f'week {n} ordinals')
    bs=collections.Counter()
    for i in L: bs[i['block']]+=int(i['duration_minutes'])
    if dict(bs)!=BT: bad.append(f'week {n} block minutes {dict(bs)}, want {BT}')
    if sum(bs.values())!=60: bad.append(f'week {n} adds to {sum(bs.values())}')
    blkord=[i['block'] for i in L]
    if blkord!=sorted(blkord,key=ORDER.index): bad.append(f'week {n} blocks out of order')
    work[n]=0; plan[n]=[]
    for i in L:
        d=i['drill_id']; w=f"week {n} step {i['ordinal']}"; nt=i['coach_note']; k=KEY.get(d,''); lv=i['scale_level']
        if i['free_text_drill']: bad.append(w+' typed free-text step')
        if d not in cur: bad.append(w+' not a current drill '+d); continue
        if lv not in sc[d]: bad.append(f"{w} level {lv!r} does not exist for {d}")
        if i['contact_level']!='none' or lib[d]['contact_level']!='none' or (lv in sc[d] and sc[d][lv]['contact_level']!='none'): bad.append(w+' contact is not none')
        if lib[d]['stage_keys'] and not set(lib[d]['stage_keys'].split('|'))&{'Y1','Y2'}: bad.append(f'{w} drill stage {lib[d]["stage_keys"]}')
        if i['rep_count']: bad.append(w+' rep_count set')
        pos=[nt.find(p) for p in NOTE]
        if -1 in pos or pos!=sorted(pos) or pos[0]!=0 or any(nt.count(p)!=1 for p in NOTE): bad.append(w+' note parts out of order '+str(pos)); continue
        ath=nt[pos[1]:pos[2]]; e=nt[pos[3]+8:pos[4]].strip(); h=nt[pos[4]+8:].strip(); el=e.lower(); hl=h.lower()
        i['_ath']=ath; i['_e']=e; i['_h']=h; i['_k']=k
        # ---- [C11] Applied Round 1 scores technique only (RULINGS-1, C2-11)
        if k=='AR1' and re.search(r'score pace|ends in defense or an exit|finish after every',nt[pos[2]:pos[3]].lower()): bad.append(f'[C11] {w} round 1 scores more than technique: {nt[pos[2]:pos[2]+70]}')
        if k=='AR1' and re.search(r'called defen',h.lower()): bad.append(f'[C11] {w} round 1 Harder adds a defensive trigger: {h[:70]}')
        if len(e)<12 or len(h)<12: bad.append(w+' empty Easier or Harder')
        if len(nt)>720: bad.append(f'{w} note {len(nt)} characters')
        # level labels against the Easier and Harder lines
        if (lv=='A')!=el.startswith('already the easier level;'): bad.append(w+' level A and the Easier line disagree')
        if (lv=='C')!=hl.startswith('already the harder level;'): bad.append(w+' level C and the Harder line disagree')
        if (lv=='C')!=el.startswith('anyone not ready runs it as designed;'): bad.append(w+' level C Easier does not drop to the drill as designed first')
        # [C3] Easier is below the step, Harder above it
        if lv=='A':
            if not re.search(REDUCE,el[25:]): bad.append(f'[C3] {w} Easier at level A does not make the work smaller')
        else:
            body=el.split(';',1)[1] if lv=='C' else el
            if k in EASY and not re.search(EASY[k],body): bad.append(f'[C3] {w} Easier is not the drill\'s easier level ({EASY[k]}): {e[:70]}')
            if k=='ROPE' and re.search(r'(?<!no )high[- ]knee',body): bad.append(f'[C3] {w} Easier still has high knees')
        if lv!='C' and k in HARD and not re.search(HARD[k],hl): bad.append(f'[C3] {w} Harder does not move toward the harder level ({HARD[k]}): {h[:70]}')
        if k not in CHAR and re.search(LEADJOB,hl): bad.append(f'[C3] {w} Harder only hands out a leading job: {h[:70]}')
        if i['block'] in ('applied_rounds','conditioning') and k!='REST':
            if 'walk' not in el or re.search(r'hold(s|ing)? (stance|still)',el): bad.append(f'[C3] {w} Easier does not shorten the work with a walk')
        # [C5] the harder level is never tied to a pass
        if re.search(r'\bpass',hl) and not re.search(r'pass (does not|or not)',hl): bad.append(f'[C5] {w} Harder is tied to a pass: {h[:70]}')
        # [C3b] a Harder may not step back toward level A, nor only repeat what the Athlete line already asks
        if k=='AR3' and re.search(r'after an action|between (actions|punches)|stand(s|ing)? still|\bslow|(once|after|when) (they|the athlete) (finish|complete)',hl): bad.append(f'[C3] {w} Harder steps back toward level A: {h[:70]}')
        if k=='AR2' and lv=='C' and re.search(r'\bthey (change|choose|pick)|their (own|choice)',hl): bad.append(f'[C3] {w} Harder swaps the called exit for a chosen one: {h[:70]}')
        if k not in CHAR and re.search(r'without (a |being |any )?(reminder|told)|no reminder',hl) and re.search(r'without (being told|a reminder|your call)|no reminder|on their own',ath.lower()): bad.append(f'[C3] {w} Harder only repeats the main line: {h[:70]}')
        c=clock(n,i)
        if c is None: continue
        C[(n,int(i['ordinal']))]=c; i['_c']=c
        plan[n].append((d,i['duration_minutes'],lv))
        if i['block']=='conditioning': work[n]+=c['work']
        # a Harder that adds a round or burst needs its time in the clock
        if re.search(r'\b(a|one more) (fourth|fifth|sixth|extra) (round|burst)|\bextra (round|burst)',hl) and 'harder level' not in nt[:pos[1]]: bad.append(f'{w} Harder adds a round with no time for it in the clock')
# ---- steps that run together say so in both clocks (running order)
PAIR=(('SPB','CFW','step 11','step 10'),('CB5','REST','step 11','step 10'),('SIM','BRC','step 6','step 3'))
for n,t in wk.items():
    L={i['_k']:i for i in its[t['template_id']] if '_k' in i}
    for a,b,ra,rb in PAIR:
        if a in L and b in L:
            ca=L[a]['coach_note'][:L[a]['coach_note'].find(' Athlete:')]; cb=L[b]['coach_note'][:L[b]['coach_note'].find(' Athlete:')]
            if ra not in ca.lower() or rb not in cb.lower(): bad.append(f'week {n}: steps {a} and {b} run together but both clocks do not name the other step')
    if 'SIM' in L and 'step 6' not in L['SIM'].get('_ath',''): bad.append(f'week {n}: the simulation Athlete line does not say the step 6 breaks come between the rounds')
# ---- [C1] time between applied-round steps is at least the rest inside them
for n,t in wk.items():
    A=[i for i in its[t['template_id']] if i['block']=='applied_rounds' and '_c' in i]
    for x,y in zip(A,A[1:]):
        cx,cy=x['_c'],y['_c']
        if cx['lead'] is None or cy['lead'] is None: bad.append(f'[C1] week {n} steps {x["ordinal"]}-{y["ordinal"]}: no rounds group to time'); continue
        rx=max([g[3] for g in cx['groups'] if 'round' in g[2]] or [0]); ry=max([g[3] for g in cy['groups'] if 'round' in g[2]] or [0])
        gap=cx['tail']+cy['lead']
        if gap<max(rx,ry): bad.append(f'[C1] week {n}: {gap} s between step {x["ordinal"]} and step {y["ordinal"]}, but the rest inside them is {max(rx,ry)} s')
# ---- conditioning doses as the manual states them, full in every week (C7 / M2)
def grp(i,pat): return [g for g in i.get('_c',{}).get('groups',[]) if re.search(pat,g[2])]
for n,t in wk.items():
    ph=(n-1)//4+1; L={i['drill_id']:i for i in its[t['template_id']]}
    if ph==1:
        b=grp(L.get(K['SPB'],{}),r'bursts')
        if len(b)!=1 or b[0][:2]!=(5,20) or b[0][3]!=40 or 'footwork' not in b[0][4]: bad.append(f'[C7] week {n} is not the manual 5 x 20 s bursts with 40 s footwork between')
    elif ph==2:
        b=grp(L.get(K['PB4'],{}),r'bursts')
        if len(b)!=1 or b[0][:2]!=(4,30) or b[0][3]==0: bad.append(f'[C7] week {n} is not the manual 4 x 30 s bursts with a recovery')
        fr=grp(L.get(FRS,{}),r'fourth round')
        if (n in (7,8))!=(FRS in L) or (n in (7,8) and len(fr)!=1): bad.append(f'week {n} Fourth-Round Simulation placement')
    else:
        b=grp(L.get(K['CB5'],{}),r'bursts')
        if len(b)!=1 or b[0][:2]!=(5,30) or b[0][3]!=60 or 'strict rest' not in b[0][4]: bad.append(f'[C7] week {n} is not the manual 5 x 30 s bursts with strict 1 min rests')
    print(f'week {n:>2}: conditioning work {work[n]//60} min {work[n]%60} s')
for n,t in wk.items():
    if (FRS in [i['drill_id'] for i in its[t['template_id']]])!=(n in (7,8)): bad.append(f'week {n}: the Fourth-Round Simulation belongs to weeks 7 and 8 only')
# ---- [C7] manual doses on the main line in the technical and character blocks (M1)
FLOOR={'JAB','PIVOT','BREATH','DEF','LAYER','SLIP','ROPE'}
for n,t in wk.items():
    ph=(n-1)//4+1
    for i in its[t['template_id']]:
        k=i.get('_k'); a=i.get('_ath','').lower(); w=f"week {n} step {i['ordinal']}"
        if k in FLOOR and i['scale_level']=='A': bad.append(f'[C7] {w} {k} at level A leaves the manual dose out of the main line')
        if k=='JAB' and ph==1 and not ('10 slow' in a and '10 moderate' in a): bad.append(f'[C7] {w} jab main line is not 10 slow and 10 moderate')
        if k=='PIVOT' and ph==1 and not ('two punches' in a and 'pivot' in a): bad.append(f'[C7] {w} pivot main line is not after two punches')
        if k=='BREATH' and not (re.search(r'in for 4',a) and re.search(r'out for 6',a)): bad.append(f'[C7] {w} breathing main line is not 4 in, 6 out')
        if k=='BREATH' and re.search(r'in for 3|out for 4\b',a): bad.append(f'[C7] {w} breathing main line uses a shorter count')
        if k=='DEF' and not ('counter' in a and 'cue' in a and 'no counter' not in a): bad.append(f'[C7] {w} defense main line has no counter on cue')
        if k=='LAYER' and 'tired' not in a: bad.append(f'[C7] {w} layering main line is not done tired')
        if k=='COMP' and not (re.search(r'calm|composure',a+i['coach_note'].lower()) and re.search(r'correction|accountab|own',a)): bad.append(f'{w} the character step does not carry both composure and accountability')
# ---- [C9] rope high knees in spells of 30 s or less
for i in I:
    if i.get('_k')!='ROPE': continue
    w=f"step {i['ordinal']} of {i['template_id']}"; nt=i['coach_note']
    for m in re.finditer(rf'({DS}) (?:of )?high[- ]knees?',nt):
        if sec(m.group(1))>30: bad.append(f'[C9] {w}: {m.group(0)} is a high-knee spell over 30 s')
    for g in i.get('_c',{}).get('groups',[]):
        if 'high knee' in g[2] and g[1]>30: bad.append(f'[C9] {w}: high-knee spells of {g[1]} s')
    if re.search(r'high[- ]knees?[^.;]*(one long|join|all the way|full minute|without (a )?stop)|(one long|full minute) (of )?high[- ]knee',nt.lower()): bad.append(f'[C9] {w}: a long high-knee spell in the words')
    m9=re.search(r'(\d+) s of the stage they',nt)
    if m9 and int(m9.group(1))>30 and not re.search(r'high knees[^.;]*\d+ s spells',i.get('_ath','')): bad.append(f'[C9] {w}: a chosen stage of {m9.group(1)} s can be one high-knee spell over 30 s')
# ---- [C7b] the rope line keeps its three manual stages on the main line (M1)
for i in I:
    if i.get('_k')!='ROPE': continue
    mn=i['coach_note'][:i['coach_note'].find(' Athlete:')].lower()  # the Clock holds the dose
    mn0=re.sub(r'\d+ x [^=]*= [^,]*','',mn)  # the easy rhythm between high-knee spells is not the rhythm stage
    if not (re.search(r'rhythm|first two stages',mn0) and re.search(r'alternating|first two stages',mn0) and re.search(r'high[- ]knee',mn)): bad.append(f"[C7] step {i['ordinal']} of {i['template_id']}: the rope clock drops a manual stage (rhythm, alternating feet, high knees)")
# ---- [C9b] a rope Harder that adds high-knee time names the stage that gives it up, so it fits the clock
WN=dict(two=2,three=3,four=4,five=5,six=6,seven=7,second=2,third=3,fourth=4,fifth=5,sixth=6,seventh=7)
for i in I:
    if i.get('_k')!='ROPE' or '_c' not in i: continue
    hk=[g for g in i['_c']['groups'] if 'high knee' in g[2]]
    if not hk: continue
    N,Dk=hk[0][0],hk[0][1]; hl=i['_h'].lower()
    nh=[WN[m.group(1)] for m in re.finditer(r'\b(two|three|four|five|six|seven) (?:[\w-]+ )?spells',hl)]
    nh+=[WN[m.group(1)] for m in re.finditer(r'\b(second|third|fourth|fifth|sixth|seventh) (?:\d+ s )?(?:high-knee )?spell',hl)]
    dh=[int(x) for x in re.findall(r'(\d+) s (?:high-knee )?spells?\b',hl)]+[int(x) for x in re.findall(r'(?:go(?:es)? to|still|each) (\d+) s\b',hl)]
    if (max(nh or [0])>N or max(dh or [0])>Dk) and not re.search(r'taking|taken from|using up',hl): bad.append(f"[C9] step {i['ordinal']} of {i['template_id']}: the rope Harder adds high-knee time ({max(nh or [0])} spells, {max(dh or [0])} s; the clock has {N} x {Dk} s) without naming the stage it comes from")
# ---- [C9c] a rope Harder keeps every spell at 30 s or less, and the time it says it takes equals the high-knee time it adds
for i in I:
    if i.get('_k')!='ROPE' or '_c' not in i: continue
    hk=[g for g in i['_c']['groups'] if 'high knee' in g[2]]
    if not hk: continue
    N,Dk,_,gap,_=hk[0]; hl=i['_h'].lower(); w=f"step {i['ordinal']} of {i['template_id']}"
    dh=[int(x) for x in re.findall(r'(\d+) s (?:high-knee )?spells?\b',hl)]+[int(x) for x in re.findall(r'(?:go(?:es)? to|still|each) (\d+) s\b',hl)]
    if max(dh or [0])>30: bad.append(f'[C9] {w}: the Harder makes a high-knee spell {max(dh)} s')
    m=re.search(r'(?:taking|using up)(?: its| the last)? (\d+) s\b',hl)
    if not m: continue
    nh=[WN[x] for x in re.findall(r'\b(two|three|four|five|six|seven) (?:[\w-]+ )?spells',hl)]+[WN[x] for x in re.findall(r'\b(second|third|fourth|fifth|sixth|seventh) (?:\d+ s )?(?:high-knee )?spell',hl)]
    n1=max(nh+[N]); d1=max(dh+[Dk]); lk=re.search(r'last (two|three|four|five|six)',hl)
    k=WN[lk.group(1)] if lk else (N if d1>Dk else 0)
    added=(n1-N)*(d1+gap)+k*(d1-Dk); took=int(m.group(1))*(k if 'before each' in hl else 1)
    if added!=took: bad.append(f'[C9] {w}: the Harder adds {added} s of high-knee time but takes {took} s')
# ---- check weeks: manual bursts full, lighter only through added work, real percentage stated (M2)
fm=lambda s:(f'{s//60} min {s%60} s' if s%60 and s//60 else (f'{s%60} s' if s<60 else f'{s//60} min'))
PCT={}
for n in (4,8,12):
    a,b=work[n-1],work[n]; q=round(100*(1-b/a)); txt=wk[n]['coach_notes']; PCT[n]=q
    print(f'check week {n}: {fm(b)} of work in place of {fm(a)}, {q} percent less')
    if not b<a: bad.append(f'week {n} is not lighter than week {n-1}')
    if f'{fm(b)} of work in place of {fm(a)}, {q} percent less' not in txt: bad.append(f'week {n} coach notes do not state {fm(b)} in place of {fm(a)}, {q} percent less')
    if 'check week (AI addition)' not in txt: bad.append(f'week {n} not labelled a check week (AI addition)')
    tech=[i for i in its[wk[n]['template_id']] if i['block']=='technical']
    if any(i['scale_level']!='B' or 'mark pass or not yet' not in i['coach_note'].lower() for i in tech): bad.append(f'week {n} technical steps not at B with an exit mark')
    if 'quietly' not in txt: bad.append(f'week {n} notes do not say marks are given quietly')
    ch=' '.join(i['coach_note'] for i in its[wk[n]['template_id']] if i['block']=='character_integration').lower()
    if re.search(r'(give|tell)s? each (athlete|one) their (technical )?marks|marks in a word|read out',ch): bad.append(f'week {n} reads marks out in the circle')
    if not re.search(r'half (of )?the room|halves',txt): bad.append(f'week {n} notes do not say which half of the room is marked when')
for n in range(1,13):
    if n%4 and 'mark pass or not yet' in ' '.join(i['coach_note'].lower() for i in its[wk[n]['template_id']]): bad.append(f'week {n} marks exits but is not a check week')
w1=its[wk[1]['template_id']][2]
if w1['drill_id']!=K['STANCE'] or 'Baseline Movement Assessment' not in wk[1]['coach_notes'] or 'stable, developing or breaks' not in w1['coach_note']: bad.append('week 1 step 3 does not carry the Baseline Movement Assessment')
for p in ('stance balance','step control','pivot','weight transfer','guard recovery','finishing in shape','balance once the hands'):
    if p not in w1['coach_note']: bad.append('week 1 baseline does not mark '+p)
# ---- [C2] counts in the words match the clock
NUMW=dict(one=1,two=2,three=3,four=4,five=5,six=6,seven=7,eight=8,nine=9,ten=10,twelve=12,eighteen=18,twenty=20,dozen=12)
def num(x): return int(x) if x.isdigit() else NUMW.get(x.lower().replace('a dozen','dozen'))
PART={'SPB':'CFW','CFW':'SPB','CB5':'REST','REST':'CB5','SIM':'BRC','BRC':'SIM','PB4':'FRS','FRS':'PB4'}
for n,t in wk.items():
    L={i.get('_k'):i for i in its[t['template_id']]}
    for i in its[t['template_id']]:
        if '_c' not in i: continue
        w=f"week {n} step {i['ordinal']}"; Ns={g[0] for g in i['_c']['groups']}|{g[0] for g in L.get(PART.get(i['_k']),{}).get('_c',{}).get('groups',[])}
        for m in re.finditer(r'(?<!step )\b(one|two|three|four|five|six|\d+)\s+(?:[\w-]+\s+)?(bursts|rounds|breaks)\b',i['_ath'],re.I):
            if num(m.group(1)) not in Ns: bad.append(f'[C2] {w}: "{m.group(0)}" but the clock has {sorted(Ns)}')
        for m in re.finditer(r'about (\d+) of the (\d+) breaks over two sessions',i['coach_note']):
            br=[g[0]-1 for g in L.get('SIM',{}).get('_c',{}).get('groups',[]) if 'round' in g[2]]
            if not br or int(m.group(2))!=2*br[0]: bad.append(f'[C2] {w}: {m.group(2)} breaks over two sessions, the clock gives {2*br[0] if br else 0}')
        for m in re.finditer(r'about (a dozen|\w+) breaths',i['coach_note']):
            body=re.sub(r'\([^)]*\)','',i['coach_note'][:i['coach_note'].find(' Athlete:')]); T_=max(sec(x.group(0)) for x in re.finditer(DUR,body))
            if num(m.group(1)) is None or abs(num(m.group(1))*10-T_)>0.25*T_: bad.append(f'[C2] {w}: about {m.group(1)} breaths does not fit {T_} s at 4 in and 6 out')
        for m in re.finditer(r'about (\d+) of (\d+)',i['coach_note']):
            if int(m.group(1))>int(m.group(2)): bad.append(f'[C2] {w}: about {m.group(1)} of {m.group(2)}')
# ---- [C4] claims in the notes, steps and sheet match the numbers
BLOCKW={b:[n for n in wk if (n-1)//4+1==b] for b in (1,2,3)}
for n,t in wk.items():
    txt=t['intent']+' '+t['coach_notes']+' '+' '.join(i['coach_note'] for i in its[t['template_id']])
    for m in re.finditer(r'(biggest|hardest|largest) conditioning week( of block (\d))?',txt):
        pool=BLOCKW[int(m.group(3))] if m.group(3) else list(wk)
        if max(pool,key=lambda x:work[x])!=n: bad.append(f'[C4] week {n} claims "{m.group(0)}" but week {max(pool,key=lambda x:work[x])} has the most work')
for m in re.finditer(r'[Ww]eek (\d+) is the biggest conditioning week( of block (\d))?',SHEET):
    pool=BLOCKW[int(m.group(3))] if m.group(3) else list(wk)
    if max(pool,key=lambda x:work[x])!=int(m.group(1)): bad.append(f'[C4] sheet: "{m.group(0)}" is wrong')
for m in re.finditer(r'the biggest of the twelve is week (\d+)',SHEET):
    if max(wk,key=lambda x:work[x])!=int(m.group(1)): bad.append(f'[C4] sheet: "{m.group(0)}" is wrong')
RND={}
for n,t in wk.items():
    g=[gg for i in its[t['template_id']] if i['block']=='applied_rounds' and '_c' in i for gg in i['_c']['groups'] if 'round' in gg[2]]
    RND[n]=g[0] if g else None
    if len({(x[0],x[1],x[3]) for x in g})>1: bad.append(f'week {n} applied-round steps have different round lengths')
lens=sorted({RND[n][1] for n in RND if RND[n]}); rests=sorted({RND[n][3] for n in RND if RND[n]}); full=[n for n in RND if RND[n] and RND[n][3]==60]
m=re.search(r'Applied rounds run from (.+?) to (.+?), with rests from (.+?) to (.+?); the rest is a full minute in weeks ([\d, ]+),',SHEET)
if not m or (m.group(1),m.group(2),m.group(3),m.group(4))!=(fm(lens[0]),fm(lens[-1]),fm(rests[0]),fm(rests[-1])) or [int(x) for x in m.group(5).split(',')]!=full: bad.append('[C4] the sheet\'s round and rest lengths do not match the clocks')
if re.search(r'rests? (get|got|are) shorter|a third lighter',SHEET+' '.join(t['coach_notes'] for t in T)): bad.append('[C4] a claim about rests or a third lighter that the clocks do not show')
# ---- [C10] the sheet's numbers are the data's numbers
rows={}
for line in SHEET.splitlines():
    mm=re.match(r'\| (?:\*\*)?(\d+)(?: check\*\*)? \|',line)
    if mm: rows[int(mm.group(1))]=line
if sorted(rows)!=list(range(1,13)): bad.append(f'[C10] the sheet table has weeks {sorted(rows)}')
for n in rows:
    N,du,_,r,_=RND[n] or (0,0,'',0,'')
    if f'| {N} x {fm(du)} rounds, {fm(r)} rest |' not in rows[n]: bad.append(f'[C10] sheet week {n} round length or rest is not {N} x {fm(du)}, {fm(r)} rest')
    if not re.search(r'\| '+re.escape(fm(work[n]))+r'(?: \||,)',rows[n]): bad.append(f'[C10] sheet week {n} conditioning work is not {fm(work[n])}')
    if n in PCT and f'{PCT[n]} percent less than week {n-1}' not in rows[n]: bad.append(f'[C10] sheet week {n} does not give {PCT[n]} percent')
for m in re.finditer(r'(\d+) percent',SHEET):
    if int(m.group(1)) not in PCT.values(): bad.append(f'[C10] sheet gives {m.group(0)}, which no check week has')
if f'{PCT[4]}, {PCT[8]} and {PCT[12]} percent less than the week before' not in SHEET: bad.append('[C10] sheet check-week percentages are not the data\'s')
if 'The call stands in for a punch; nothing is ever thrown.' not in SHEET or 'the call is the punch' in SHEET: bad.append('sheet wording for the call (checker NOTE 18)')
# ---- every workout differs from the week before
for n in range(2,13):
    a=its[wk[n-1]['template_id']]; b=its[wk[n]['template_id']]
    if (n-1)//4==(n-2)//4 and plan[n]==plan[n-1]: bad.append(f'week {n} has the same drills, minutes and levels as week {n-1}')
    if any(x['coach_note']==y['coach_note'] for x,y in zip(a,b)) or wk[n]['coach_notes']==wk[n-1]['coach_notes'] or wk[n]['intent']==wk[n-1]['intent']: bad.append(f'week {n} repeats a note of week {n-1}')
# ---- no sentence copied between weeks, except a drill's own fixed wording and the manual's own lines (C6)
norm=lambda s:re.sub(r'\W+',' ',s.lower()).strip()
fixed=collections.defaultdict(str)
for d in set(i['drill_id'] for i in I):
    if d in lib: fixed[d]=norm(' '.join(lib[d].values())+' '+' '.join(' '.join(v.values()) for v in sc[d].values()))
MAN={p:norm(old[t]['intent']+' '+old[t]['coach_notes']) for p,t in PH.items()}
PREFIX={norm('Anyone not ready runs it as designed')}
def manual(x,ph):
    y=norm(x); y=y[len('manual this phase '):] if y.startswith('manual this phase ') else y
    return y in MAN[ph] or y in PREFIX
sent=collections.defaultdict(set)
def cut(txt): return [x for x in re.split(r'(?<=[.!?;])\s+|(?:Clock|Athlete|Watch|Easier|Harder):',txt) if len(norm(x).split())>=6]
for n,t in wk.items():
    ph=(n-1)//4+1
    for x in cut(t['intent']+' '+t['coach_notes']):
        if not manual(x,ph): sent[norm(x)].add((n,'page'))
    for i in its[t['template_id']]:
        for x in cut(i['coach_note']):
            if norm(x) not in fixed[i['drill_id']] and not manual(x,ph): sent[norm(x)].add((n,'step '+i['ordinal']))
for k,v in sent.items():
    if len({a for a,_ in v})>1: bad.append(f'same sentence in weeks {sorted(v)}: {k[:90]}')
    elif len(v)>1: bad.append(f'same sentence twice in one week {sorted(v)}: {k[:90]}')
# ---- words and forms not wanted in coach text or the sheet
txt=' '.join([t['intent']+' '+t['coach_notes'] for t in T]+[i['coach_note'] for i in I])
for p in ('concussion','medical','consult','physician','doctor','injur','disclaimer','warning','stop the drill'):
    if p in (txt+SHEET).lower(): bad.append('word not wanted: '+p)
for pat,why in ((r'\b(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day','a day name in coach text'),(r'\b(he|she|his|her|him)\b','he or she in coach text'),(r'drl_|wtp_|OD-20|NEW-|PK-|Q-44','an id in coach text'),('[“”‘’]','curly quotes'),(r'\bspar','sparring')):
    m=re.search(pat,txt+' '+SHEET,re.I if 'he|' in pat or 'spar' in pat else 0)
    if m: bad.append(why+': '+m.group(0))
m=re.search(r'\b(fastest|quickest|best|first (back|to|done|finished))\b',txt+' '+SHEET,re.I)
if m: bad.append('[C8] a ranking word: '+m.group(0))
# ---- 48 plan days
blocks={1:'trb_c64abe90c8c37d',2:'trb_cad7c5df114c63',3:'trb_bfa65096c50477'}
DAYS=['Monday','Tuesday','Wednesday','Thursday']
mp=collections.defaultdict(list)
for r in MAP: mp[int(r['week'])].append(r)
if len(MAP)!=48 or sorted(mp)!=list(range(1,13)): bad.append(f'{len(MAP)} plan days, want 48 over weeks 1 to 12')
for n in range(1,13):
    rows_=mp[n]; o=(n-1)//4+1
    if [r['day'] for r in rows_]!=DAYS: bad.append(f'week {n} days {[r["day"] for r in rows_]}')
    for r in rows_:
        if (r['track_id'],r['track_block_id'],r['block_order'],r['week_in_block'],r['template_lineage_id'])!=(TR,blocks[o],str(o),str((n-1)%4+1),wk[n]['template_id']): bad.append(f'plan day {r}')
main=[r for r in R(S+'/training-tracks/seed_track_block_sessions.csv') if r['track_id']==TR]
if len(main)!=48 or {(r['week'],r['day']) for r in main}!={(r['week'],r['day']) for r in MAP}: bad.append('plan days do not match the 48 day slots on main')
bl={int(r['block_order']):r['track_block_id'] for r in R(S+'/training-tracks/seed_track_blocks.csv') if r['track_id']==TR}
if bl!=blocks: bad.append('track blocks on main differ, by block order: '+str(bl))
# ---- [C11s] sweep, round 6: Applied Round 1 is technique only in every line, every week: step text, notes and the sheet's round 1 column
NOAR1=r'defen|exit|counter|trigger|corner|\bcalled? (a |the )?(slip|catch|step)\b|\bpace\b(?! (is what )?keeps)'
for i in I:
    if i.get('_k')!='AR1': continue
    m=re.search(NOAR1,i['coach_note'][i['coach_note'].find('Athlete:'):].lower())
    if m: bad.append(f"[C11] step {i['ordinal']} of {i['template_id']}: round 1 text holds '{m.group(0)}'")
for n,t in wk.items():
    for s_ in re.split(r'(?<=[.;])\s',t['coach_notes']):
        for r1 in re.finditer(r'round 1\b',s_,re.I):
            st=s_.rfind(', ',0,r1.start())+1; nx=re.search(r'round [23]|rounds 2',s_[r1.end():],re.I)
            win=s_[st:r1.end()+(nx.start() if nx else len(s_))]
            m=re.search(NOAR1,win.lower())
            if m: bad.append(f"[C11] week {n} notes: a round 1 clause holds '{m.group(0)}': {win.strip()[:70]}")
for row in SHEET.splitlines():
    if row.startswith('|') and not row.startswith('| Week') and not row.startswith('|---'):
        cells=[x.strip() for x in row.strip('|').split('|')]
        if len(cells)>=4 and re.search(NOAR1,cells[3].lower()): bad.append(f'[C11] sheet round 1 cell: {cells[3]}')
# ---- [C9s] sweep, round 6: no open-ended effort that could run past a 30 s spell
for i in I:
    m=re.search(r'for as long as|as long as they can|until they tire|until it stops|no time limit',i['coach_note'],re.I)
    if m: bad.append(f"[C9] step {i['ordinal']} of {i['template_id']}: open-ended effort '{m.group(0)}'")
# ---- [C12] sweep, round 6: no marks or scores in the circle; a character step names marks only to keep them out of it
for i in I:
    if i.get('_k') not in CHAR: continue
    for s_ in re.split(r'(?<=[.;])\s',i['coach_note']):
        if re.search(r'\b(marks?|marked|scores?|scored|pass or not yet)\b',s_,re.I) and not re.search(r'out of the circle|never in the circle|quietly',s_,re.I):
            bad.append(f"[C12] step {i['ordinal']} of {i['template_id']}: marks or scores in the circle: {s_.strip()[:70]}")
for n,t in wk.items():
    for s_ in re.split(r'(?<=[.;])\s',t['coach_notes']):
        if re.search(r'circle',s_,re.I) and re.search(r'\b(marks?|scores?)\b',s_,re.I) and not re.search(r'out of the circle|never in the circle|quietly',s_,re.I):
            bad.append(f'[C12] week {n} notes: marks or scores in the circle: {s_[:70]}')
# ---- [C13] round 7: a summary (intent, notes, sheet round 3 cell) names only the round 3 calls the week's step 9 main line runs; Harder-only calls stay out
CALLW=r'\b(catch|slip|step|out|corner|hands)(?:e?s)?\b'
UNIV=r'every (defensive )?call|all (the )?calls|any call|every defen'
SROWS=[r_ for r_ in SHEET.splitlines() if re.match(r'\| \**\d',r_)]
for n,t in wk.items():
    a3=[i for i in its[t['template_id']] if i.get('_k')=='AR3']
    if not a3: continue
    mainl=a3[0]['_ath'].lower(); have=set(m.group(1) for m in re.finditer(CALLW,mainl)); univ_ok=bool(re.search(r'any call|every call',mainl))
    texts=[]
    for s_ in re.split(r'(?<=[.;])\s',t['intent']+' '+t['coach_notes']):
        if re.search(r'round 3|\bcall(s|ed)?\b',s_,re.I): texts.append(', '.join(x for x in s_.split(', ') if 'Harder' not in x))
    if len(SROWS)>=n:
        cells=[x.strip() for x in SROWS[n-1].strip('|').split('|')]
        if len(cells)>=5: texts.append(cells[4])
    for x in texts:
        xl=x.lower(); extra=set(m.group(1) for m in re.finditer(CALLW,xl))-have
        if extra: bad.append(f'[C13] week {n}: a summary names round 3 calls the step 9 main line does not run {sorted(extra)}: {x[:70]}')
        if re.search(UNIV,xl) and not univ_ok: bad.append(f'[C13] week {n}: a summary says every call, but step 9 main line lists its calls: {x[:70]}')
print('workouts',len(T),'steps',len(I),'plan days',len(MAP),'| longest step note',max(len(i['coach_note']) for i in I),'| longest coach notes',max(len(t['coach_notes']) for t in T))
print('FAILS',len(bad)); [print(' ',b) for b in bad]
sys.exit(1 if bad else 0)
