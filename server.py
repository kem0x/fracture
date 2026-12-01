"""Fracture: a small server for the browser studio in dist/.

It serves the studio, saves sessions and keeps a library of audio you bring in. It needs only
Python 3.10+. Optional: text-to-audio generation through a ComfyUI server (see README.md).

Settings, all optional, come from the environment:
  FRACTURE_HOST            address to listen on (default 127.0.0.1; use 0.0.0.0 for your network)
  FRACTURE_PORT            port (default 7862)
  FRACTURE_DATA            folder for sessions and audio (default ./data next to this file)
  FRACTURE_COMFY_URL       ComfyUI address, for example http://127.0.0.1:8188 (turns generation on)
  FRACTURE_COMFY_WORKFLOW  path to the ComfyUI workflow (API format) used for generation
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import asyncio
import json
import math
import mimetypes
import os
import random
import re
import struct
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import wave

for extension, kind in {'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.woff2':'font/woff2','.mp3':'audio/mpeg','.svg':'image/svg+xml'}.items():
    mimetypes.add_type(kind, extension)

HERE = Path(__file__).resolve().parent
DATA = Path(os.environ.get('FRACTURE_DATA') or HERE / 'data').resolve()
KIT = DATA / 'kit'                     # optional: your own sample kit (kit/sample-kit.json plus WAV files)
STATIC = HERE / 'dist'
HOST = os.environ.get('FRACTURE_HOST', '127.0.0.1')
PORT = int(os.environ.get('FRACTURE_PORT', '7862'))
COMFY = os.environ.get('FRACTURE_COMFY_URL', '').rstrip('/')
WORKFLOW = Path(os.environ['FRACTURE_COMFY_WORKFLOW']).expanduser() if os.environ.get('FRACTURE_COMFY_WORKFLOW') else None
GENERATOR = bool(COMFY and WORKFLOW)
LOCK = threading.RLock()
ENGINE = {}
for directory in [DATA, DATA/'assets', DATA/'projects', DATA/'jobs']:
    directory.mkdir(parents=True, exist_ok=True)

def read_json(path, default=None):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default

def write_json(path, value):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, indent=2))
    temporary.replace(path)

def comfy(path, data=None):
    body = json.dumps(data).encode() if data is not None else None
    request = urllib.request.Request(COMFY+path, data=body, headers={'Content-Type':'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise ValueError(error.read().decode()) from error

async def watch_engine():
    try:
        import aiohttp                  # only needed for live generation progress
    except ImportError:
        print('Install aiohttp to see live generation progress (pip install aiohttp).', flush=True)
        return
    while True:
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None,sock_connect=10)) as session:
                async with session.ws_connect(COMFY.replace('http','ws',1)+'/ws?clientId=fracture-monitor',heartbeat=30) as socket:
                    async for message in socket:
                        if message.type!=aiohttp.WSMsgType.TEXT:continue
                        event=json.loads(message.data)
                        data=event.get('data',{})
                        if event['type']=='execution_start':
                            with LOCK:
                                ENGINE.clear()
                                ENGINE.update(prompt_id=data.get('prompt_id'),phase='Loading models',updated_at=time.time())
                        elif event['type'] in ['executing','progress']:
                            node=str(data.get('node',''))
                            phase='Generating'
                            with LOCK:
                                if event['type']=='executing':ENGINE.clear()
                                ENGINE.update(prompt_id=data.get('prompt_id'),node=node,phase=phase,updated_at=time.time())
                                if event['type']=='progress':ENGINE.update(value=data['value'],maximum=data['max'],percent=round(100*data['value']/max(1,data['max'])))
                        elif event['type']=='execution_success':
                            with LOCK:ENGINE.update(phase='Finished',percent=100,updated_at=time.time())
        except Exception:
            await asyncio.sleep(3)

def create_starter():
    target = DATA/'assets/starter-break.wav'
    if target.exists():
        return
    rate, bpm, bars = 32000, 200, 2
    duration = bars*4*60/bpm
    samples = [0.0]*round(rate*duration)
    rng = random.Random(24011)
    def hit(kind, step, velocity=1):
        start = round(step*60/bpm/4*rate)
        length = {'kick':0.24, 'snare':0.17, 'hat':0.06}[kind]
        previous = 0
        for index in range(min(round(length*rate), len(samples)-start)):
            t=index/rate
            noise=rng.uniform(-1,1)
            if kind=='kick':
                value=math.sin(2*math.pi*(47*t+6*(1-math.exp(-t*35))))*math.exp(-t*24)+noise*math.exp(-t*450)*0.17
            elif kind=='snare':
                previous=previous*0.58+noise*0.42
                value=(noise-previous)*math.exp(-t*28)*0.75+math.sin(2*math.pi*185*t)*math.exp(-t*43)*0.26
            else:
                value=(noise-previous)*math.exp(-t*90)*0.22
                previous=noise
            samples[start+index]+=value*velocity
    for step in [0,6,10,16,22,27]:hit('kick',step,0.9)
    for step in [4,12,20,28]:hit('snare',step,0.85)
    for step in [3,11,15,18,25,30,31]:hit('snare',step,0.24 if step%2 else 0.35)
    for step in range(32):hit('hat',step,0.6 if step%2 else 0.35)
    peak=max(abs(s) for s in samples)
    with wave.open(str(target),'wb') as output:
        output.setnchannels(2)
        output.setsampwidth(2)
        output.setframerate(rate)
        output.writeframes(b''.join(struct.pack('<hh',round(s/peak*26000),round(s/peak*26000)) for s in samples))

create_starter()

def library():
    assets = []
    for sample in read_json(KIT/'sample-kit.json', []):
        path = KIT/(sample['id']+'.wav')
        if path.is_file():
            assets.append({**sample, 'path':str(path)})
    assets.append({'id':'starter-break','name':'Workbench break','kind':'starter','role':'breaks','bpm':200,
             'description':'Original synthesized drums. A two-bar break to start chopping.',
             'path':str(DATA/'assets/starter-break.wav'),'duration':2.4})
    assets+=read_json(DATA/'assets.json',[])
    for path in (DATA/'jobs').glob('*.json'):
        job=read_json(path,{})
        if job.get('asset'):assets.append(job['asset'])
    return assets

def public_asset(asset):
    result={key:value for key,value in asset.items() if key!='path'}
    result['url']='/api/audio/'+asset['id']
    if asset.get('revision'):
        result['url'] += '?v=' + str(asset['revision'])
    return result


SESSION_NAME = re.compile(r'[a-z0-9][a-z0-9-]{0,39}')
SESSIONS = DATA/'projects/sessions'
HISTORY = DATA/'projects/history'
TEMPLATES = STATIC/'templates'
SESSIONS.mkdir(parents=True, exist_ok=True)
HISTORY.mkdir(parents=True, exist_ok=True)

def session_name(query):
    return (urllib.parse.parse_qs(query).get('session') or [''])[0]

def project_file(query):
    session = session_name(query)
    if session and SESSION_NAME.fullmatch(session):
        template = TEMPLATES/(session+'.json')
        return SESSIONS/(session+'.json'), template if template.is_file() else None
    return DATA/'projects/latest.json', None

def keep_history(path, session):
    """Copy the previous save aside when it is more than 20 minutes old, keeping 30 per session."""
    try:
        if not path.is_file() or time.time() - path.stat().st_mtime < 20*60:
            return
        label = session or 'workbench'
        stamp = time.strftime('%Y%m%d-%H%M%S', time.localtime(path.stat().st_mtime))
        (HISTORY/f'{label}-{stamp}.json').write_bytes(path.read_bytes())
        old = sorted(HISTORY.glob(f'{label}-*.json'))[:-30]
        for item in old:
            item.unlink()
    except OSError:
        pass

def session_list():
    found = []
    def describe(session, path, template=None):
        source = path if path.is_file() else template
        if source is None or not source.is_file():
            return
        data = read_json(source, {}) or {}
        found.append({'id': session, 'name': data.get('name') or 'Untitled session', 'bpm': data.get('bpm'),
                      'bars': data.get('bars'), 'saved': path.is_file(),
                      'updatedAt': round(source.stat().st_mtime*1000)})
    describe('', DATA/'projects/latest.json')
    for path in sorted(SESSIONS.glob('*.json')):
        if SESSION_NAME.fullmatch(path.stem):
            describe(path.stem, path)
    return found

def track_job(job):
    path=DATA/'jobs'/(job['id']+'.json')
    try:
        for _ in range(1080):
            history=comfy('/history/'+job['prompt_id']).get(job['prompt_id'])
            if history:
                status=history.get('status',{})
                if status.get('status_str')=='error':raise ValueError('Music generation failed. Check the ComfyUI queue for details.')
                if status.get('completed'):
                    files=[item for output in history.get('outputs',{}).values() for item in output.get('audio',[])]
                    audio=next((item for item in files if Path(item['filename']).suffix.lower() in ('.mp3','.flac','.wav','.ogg')),None)
                    if not audio:raise ValueError('The workflow finished without an audio file.')
                    query=urllib.parse.urlencode({'filename':audio['filename'],'subfolder':audio.get('subfolder',''),'type':audio.get('type','output')})
                    audio_path=DATA/'assets'/(job['id']+Path(audio['filename']).suffix.lower())
                    with urllib.request.urlopen(COMFY+'/view?'+query, timeout=120) as response:
                        audio_path.write_bytes(response.read())
                    job['asset']={'id':job['id'],'name':job['name'],'kind':'generated','role':job['role'],'bpm':job['bpm'],
                                  'description':job['description'],'path':str(audio_path),'duration':job['duration'],
                                  'prompt':job['caption'],'seed':job['seed']}
                    job['status']='complete'
                    write_json(path,job)
                    return
            time.sleep(5)
        raise ValueError('Generation timed out.')
    except Exception as error:
        job.update(status='failed',error=str(error))
        write_json(path,job)

DEFAULT_NODES = {'text': {'node': '4', 'caption': 'caption', 'lyrics': 'lyrics', 'duration': 'max_duration', 'seed': 'seed'},
                 'sampler': {'node': '7', 'seed': 'seed', 'steps': 'steps'}, 'save': ['9', '10'], 'steps': 30}

def workflow_graph(template):
    """The workflow file is a ComfyUI API-format graph, either bare or under "prompt". An optional
    "fracture" object says which nodes and inputs take the prompt; see README.md."""
    graph = template.get('prompt', template)
    nodes = {**DEFAULT_NODES, **template.get('fracture', {})}
    for part in ('text', 'sampler'):
        if isinstance(nodes.get(part), dict):
            nodes[part] = {**DEFAULT_NODES[part], **nodes[part]}
    return graph, nodes

class Handler(BaseHTTPRequestHandler):
    def log_message(self,format,*args):
        if '/api/state' not in self.path:super().log_message(format,*args)

    def json(self,status,value):
        encoded=json.dumps(value).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(encoded)))
        self.send_header('Cache-Control','no-store')
        self.end_headers()
        self.wfile.write(encoded)

    def file(self,path):
        size=path.stat().st_size
        start,end=0,size-1
        header=self.headers.get('Range','')
        if header:
            match=re.fullmatch(r'bytes=(\d+)-(\d*)',header)
            if not match:return self.json(416,{'error':'Unsupported byte range'})
            start=int(match[1]);end=min(int(match[2]) if match[2] else end,end)
            if start>end:return self.json(416,{'error':'Range outside file'})
        self.send_response(206 if header else 200)
        self.send_header('Content-Type',mimetypes.guess_type(str(path))[0] or 'application/octet-stream')
        self.send_header('Accept-Ranges','bytes')
        self.send_header('Content-Length',str(end-start+1))
        if header:self.send_header('Content-Range',f'bytes {start}-{end}/{size}')
        self.send_header('Cache-Control','no-cache' if path.suffix in ['.html','.js','.css'] else 'private, max-age=3600')
        self.end_headers()
        try:
            with path.open('rb') as source:
                source.seek(start)
                remaining=end-start+1
                while remaining:
                    block=source.read(min(1024*1024,remaining))
                    if not block:break
                    self.wfile.write(block)
                    remaining-=len(block)
        except (BrokenPipeError,ConnectionResetError):pass

    def do_GET(self):
        url=urllib.parse.urlsplit(self.path)
        path=urllib.parse.unquote(url.path)
        try:
            if path=='/api/library':return self.json(200,[public_asset(item) for item in library()])
            if path=='/api/state':
                jobs=[{key:value for key,value in read_json(p,{}).items() if key not in ['asset','caption','description']} for p in (DATA/'jobs').glob('*.json')]
                if not GENERATOR:
                    return self.json(200,{'generator':{'enabled':False},'jobs':jobs})
                with LOCK:engine=dict(ENGINE)
                try:
                    queue=comfy('/queue')
                    engine['online']=True
                    engine['waiting']=len(queue.get('queue_pending',[]))
                    running=queue.get('queue_running',[])
                    if not running:engine.update(phase='Finished',percent=100)
                    elif running[0][1]!=engine.get('prompt_id'):
                        engine={'online':True,'prompt_id':running[0][1],'phase':'Loading models','waiting':engine['waiting']}
                except Exception:
                    engine={'online':False,'phase':'Reconnecting to ComfyUI'}
                return self.json(200,{'generator':{'enabled':True,**engine},'jobs':jobs})
            if path=='/api/sessions':return self.json(200,{'sessions':session_list()})
            if path=='/api/project':
                saved, template = project_file(url.query)
                project = read_json(saved)
                if project is None and template:
                    project = read_json(template)
                return self.json(200, project)
            if path.startswith('/api/audio/'):
                asset=next((item for item in library() if item['id']==path.rsplit('/',1)[1]),None)
                if asset:return self.file(Path(asset['path']))
                return self.json(404,{'error':'Sample not found'})
            file=(STATIC/(path.lstrip('/') or 'index.html')).resolve()
            if file.is_relative_to(STATIC.resolve()) and file.is_file():return self.file(file)
            return self.json(404,{'error':'Not found'})
        except Exception as error:self.json(500,{'error':str(error)})

    def do_POST(self):
        url=urllib.parse.urlsplit(self.path)
        length=int(self.headers.get('Content-Length',0))
        if length>200*1024*1024:return self.json(413,{'error':'Keep each sample under 200 MB.'})
        try:
            body=self.rfile.read(length)
            if url.path=='/api/upload':
                args=urllib.parse.parse_qs(url.query)
                name=args.get('name',['Sample'])[0][:120]
                extension=Path(name).suffix.lower()
                if extension not in ['.wav','.mp3','.flac','.ogg','.m4a','.aiff','.aif','.webm']:raise ValueError('Choose an audio file.')
                asset_id=uuid.uuid4().hex
                file=DATA/'assets'/(asset_id+extension)
                file.write_bytes(body)
                item={'id':asset_id,'name':Path(name).stem,'kind':args.get('kind',['imported'])[0],
                      'role':'sample','bpm':float(args.get('bpm',['200'])[0]),'description':'Your audio','path':str(file)}
                with LOCK:
                    assets=read_json(DATA/'assets.json',[])
                    assets.append(item)
                    write_json(DATA/'assets.json',assets)
                return self.json(201,public_asset(item))
            data=json.loads(body)
            if url.path=='/api/project':
                if not isinstance(data,dict) or not isinstance(data.get('tracks'),list):raise ValueError('Invalid project')
                saved, _ = project_file(url.query)
                base = (urllib.parse.parse_qs(url.query).get('base') or [None])[0]
                with LOCK:
                    if base is not None and saved.exists():
                        # Refuse to overwrite a newer save from another tab or an update.
                        current = read_json(saved, {}) or {}
                        stamp = current.get('updatedAt') or 0
                        try:
                            base_stamp = int(float(base))
                        except ValueError:
                            base_stamp = -1
                        if stamp and stamp != base_stamp:
                            return self.json(409,{'error':'This session was saved somewhere else since you opened it.','updatedAt':stamp})
                    keep_history(saved, session_name(url.query))
                    write_json(saved,data)
                return self.json(200,{'saved':True,'updatedAt':data.get('updatedAt')})
            if url.path=='/api/generate':
                if not GENERATOR:return self.json(409,{'error':'Generation is off. Set FRACTURE_COMFY_URL and FRACTURE_COMFY_WORKFLOW to turn it on.'})
                bpm=float(data.get('bpm',200))
                duration=float(data.get('duration',30))
                if not 5<=duration<=300:raise ValueError('Choose a duration from 5 to 300 seconds.')
                description=str(data.get('description','')).strip()[:10000]
                if not description:raise ValueError('Describe the source you want to make.')
                role=str(data.get('role','breaks'))
                structure='[Instrumental]'
                if role in ('song','part'):
                    # Any style, not only breakcore. A description that starts with "Global Metadata:" is
                    # used as the whole caption; otherwise it gets a short neutral frame.
                    if description.startswith('Global Metadata:'):
                        caption=description
                    else:
                        frame=('A complete instrumental piece with distinct sections, a clear lead melody and a natural ending.' if role=='song'
                               else 'Only the instruments named above, as one clear part with room around it for other instruments.')
                        caption=f'Global Metadata: Instrumental, {bpm:g} BPM. {description}\n\nVocal Details: Instrumental. No singing, rap or intelligible speech.\n\nArrangement: {frame}'
                    structure=str(data.get('structure','')).strip()[:2000] or ('[Intro]\n\n[Instrumental]\n\n[Chorus]\n\n[Instrumental]\n\n[Outro]' if role=='song' else '[Instrumental]')
                else:
                    caption=None
                focus={
                    'breaks':'Drums and percussion only. Complex chopped acoustic jungle breakbeats, crisp ghost notes, retriggers and broken syncopation. No bass, melody, chords or voices.',
                    'bass':'Bass only. A rhythmic modulated Reese bass and sub-bass phrase with clear note movement. No drums, percussion, melody or voices.',
                    'atmosphere':'Atmosphere and melodic textures only. Evolving minor-key pads and short wistful melodic phrases. No drums, percussion or voices.',
                    'take':'A detailed instrumental breakcore source take with evolving drum edits and contrasting phrases.'
                }.get(role,'Instrumental electronic source material.')
                caption=caption or f'Global Metadata: Breakcore source material, {bpm:g} BPM. {description}\n\nVocal Details: Instrumental. No singing, rap or intelligible speech.\n\nArrangement: {focus} Keep the material useful for sampling and chopping; minimize long intros and let the groove develop immediately.'
                seed=int(data.get('seed',0)) or random.SystemRandom().randrange(1,2**32)
                job_id=uuid.uuid4().hex
                template=read_json(WORKFLOW)
                if not template:raise ValueError('The generation workflow file is missing.')
                graph,nodes=workflow_graph(template)
                text=nodes['text']
                graph[text['node']]['inputs'].update({text['caption']:caption,text['lyrics']:structure,text['duration']:duration,text['seed']:seed})
                sampler=nodes.get('sampler')
                if sampler:graph[sampler['node']]['inputs'].update({sampler['seed']:seed,sampler['steps']:nodes.get('steps',30)})
                for key in nodes.get('save',[]):graph[key]['inputs']['filename_prefix']='audio/fracture/'+job_id
                submitted=comfy('/prompt',{'prompt':graph})
                job={'id':job_id,'prompt_id':submitted['prompt_id'],'status':'queued','name':str(data.get('name','New '+role))[:80],
                     'description':description,'role':role,'bpm':bpm,'duration':duration,'caption':caption,'seed':seed,'created_at':time.time()}
                write_json(DATA/'jobs'/(job_id+'.json'),job)
                threading.Thread(target=track_job,args=(job,),daemon=True).start()
                return self.json(202,{'id':job_id,'prompt_id':submitted['prompt_id']})
            return self.json(404,{'error':'Not found'})
        except (ValueError,KeyError) as error:self.json(400,{'error':str(error)})
        except Exception as error:self.json(500,{'error':str(error)})

if __name__=='__main__':
    if GENERATOR:
        threading.Thread(target=lambda:asyncio.run(watch_engine()),daemon=True).start()
        for path in (DATA/'jobs').glob('*.json'):
            job=read_json(path,{})
            if job.get('status')=='queued':
                threading.Thread(target=track_job,args=(job,),daemon=True).start()
    shown = 'localhost' if HOST in ('127.0.0.1', '0.0.0.0') else HOST
    print(f'Fracture: http://{shown}:{PORT}  (sessions and audio in {DATA})', flush=True)
    if GENERATOR:print(f'Generation through ComfyUI at {COMFY}', flush=True)
    ThreadingHTTPServer((HOST,PORT),Handler).serve_forever()
