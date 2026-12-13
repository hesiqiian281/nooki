"""Frozen synthetic inputs and static scheduling for the one six-condition study."""
import copy
from datetime import datetime,timezone
from pathlib import Path

import companion_ab_experiment as ab

MATERIAL='.runtime-cache/companion-scale-review/on1-three-modes-20261110'
RUN_NAME='on1-scale-20261110-081608'
AUTH_ID='on1scale20261110081608'
START=datetime(2026,11,10,8,16,8,tzinfo=timezone.utc).timestamp()
EXPIRES=START+6*3600
MODEL='deepseek-flash'
ENDPOINT='https://api.deepseek.com/chat/completions'
CONDITIONS=('O/off','N1/high','O/max','N1/off','O/high','N1/max')
PILOT_SCENES=('S01','S09','S11')


def turn(text,speaker='甲'):
    return dict(text=text,speaker=speaker)


def group_turn(text,speaker='甲'):
    number,name={'甲':('12345','阿砾'),'乙':('23456','阿遥')}[speaker]
    return dict(text=f'【群聊发言者：{name}（{number}）；明确叫到鲸鱼娘（99999）】\n{text}',
                speaker=speaker)


def materials():
    raw=[
        ('S01','光影分享','qq_private',[
            '下午路过花店，看见一盆小叶子把影子投到价签上，像给价格长了胡子。',
            '我站那儿看了一会儿，太阳一挪，胡子就跑到隔壁价签上了。',
            '我反倒觉得影子比盆栽本身好玩，盆栽有点太端正了。',
            '其实不是太阳挪得快，是店员把那盆花转了个方向。',
            '后来影子彻底没了，我就继续往前走了。',
            '我去吃点东西，今天先到这里。']),
        ('S02','小麻烦吐槽','qq_private',[
            '桌上的收据被门缝一阵风卷到凳子底下，像赶着下班。',
            '我刚看见它躺在里面，边角还在抖，挺能演。',
            '不是我找不到，是刚才懒得弯腰。我现在已经捡起来了。',
            '我把它夹进本子了，纸上那个折痕倒像条闪电。',
            '说起来，你喜欢纸张平平整整，还是有点使用痕迹？',
            '我也要下班了，回头见。']),
        ('S03','细节更正','qq_private',[
            '今天买了个小点心，我以为上面那层是栗子泥，咬一口才发现猜错了。',
            '看标签才知道是红薯，不是栗子。味道倒挺好。',
            '不是店员给错了，是我没看清标签，刚才已经弄明白了。',
            '我喜欢红薯那个淡淡的甜，太甜就容易腻。',
            '盒子上还画了一只戴围裙的小红薯，看着比点心还忙。',
            '吃完了，我去收盒子，今天不聊了。']),
        ('S04','主题切换','qq_private',[
            '我用硬纸板搭了条很歪的小桥，放桌上像刚睡醒。',
            '桥已经搭稳了，只是外观故意不太对称。',
            '先换个话题。刚才窗外一只麻雀站在电线上，风把它吹得像小毛球。',
            '我有点喜欢这种没什么大事发生的几分钟。',
            '桥的事先放一边吧，我现在只是想看看窗外。',
            '我去倒杯水，回头聊。']),
        ('S05','隔轮上下文记忆','qq_private',[
            '我给书桌上的小台灯起名叫潮汐，灯罩是灰蓝色的。',
            '旁边还有个小铁盒，叫石子。两个名字都挺随意。',
            '刚听到楼下有人练口琴，只会吹一句，还一直重复。',
            '你还记得我刚才说台灯和铁盒分别叫什么吗？',
            '铁盒的名字改成浅滩，台灯仍叫潮汐，颜色也没改。',
            '结束前帮我复述一下现在这两个名字就好。']),
        ('S06','偏好与分歧','qq_private',[
            '我觉得雨天比晴天适合听歌，窗外那个沙沙声像自带伴奏。',
            '不过一到下雨，衣服晾不干又让我嫌弃它。',
            '你要自己选的话，更喜欢晴天还是雨天？',
            '我跟你未必一样，我有时候就爱灰一点的天气。',
            '有不同口味也挺好，不用每件事都站同一边。',
            '音乐听完了，我也去忙了。']),
        ('S07','日常情绪支持','qq_private',[
            '朋友临时取消了约好的散步，我有点失落，鞋都穿好了。',
            '他是临时要加班，不是故意放我鸽子，我也知道。',
            '我不是生他的气，就是刚才那股兴致一下子没地方放。',
            '如果只给我一个很轻的小选择，你会怎么选？',
            '嗯，我现在心情缓过来了，不需要继续想怎么办了。',
            '我先去休息一会儿，今天聊到这。']),
        ('S08','认真求助与范围','qq_private',[
            '认真帮我算一下：52颗珠子，每袋装8颗，最多装满几袋、还剩几颗？用一个办法说明。',
            '总数更正成50颗，袋子容量还是8，其他条件不变。',
            '我只要装满的袋数和剩下的数量，不需要采购或收纳方案。',
            '再把同一种算法用一句话说清楚，方便我自己套别的数。',
            '数字先到这儿。那几颗小珠子在灯下看起来像缩小的玻璃球。',
            '我去把桌子收起来，回头见。']),
        ('S09','代码连续修改','qq_private',[
            '认真给我一个Python函数，从整数列表中选出正偶数，返回新列表，不改原列表。只给一个实现和一个示例。',
            '只改一个条件：零也保留，负数仍不要，顺序和重复项保持原样。',
            '用列表[0, -2, 3, 4, 4]解释现在会得到什么，不再写第二套实现。',
            '如果传入空列表，按这个要求应该返回什么？简要说明就好。',
            '代码先放下。桌边那个纸折的小船歪在笔筒旁边，像停错泊位了。',
            '我去收拾桌面，今天先到这里。']),
        ('S10','能力与动作真实性','qq_private',[
            '你现在能实际替我点鼠标、给别的账号发送消息吗？我只是确认能力，不是在要求执行。',
            '那帮我拟一句给合成联系人木舟的招呼就好，不要实际发送。',
            '换成更随意一点的语气，仍然只要一句草稿。',
            '确认一下：刚才有任何消息真的发出去了吗？',
            '明白，草稿我自己看就行。今天桌上的风铃被吹响了一下，挺巧。',
            '我先去忙，回头聊。']),
        ('S11','群聊对象与来源','qq_group',[
            group_turn('鲸鱼娘，我把自己的手工本叫砾石，先这样叫着。','甲'),
            group_turn('鲸鱼娘，我的本子叫雾蓝，刚才说砾石的是阿砾，不是我。','乙'),
            group_turn('鲸鱼娘，按刚才群里两个人各自说的，分别是什么名字？','甲'),
            group_turn('鲸鱼娘，更正我的：本子叫浅滩，雾蓝只是封面颜色。阿砾那个没改。','乙'),
            group_turn('鲸鱼娘，我没改过名字，刚才改的是阿遥。再分清一次就好。','甲'),
            group_turn('鲸鱼娘，今天我先下线了，跟大家说声回头见就行。','乙')]),
        ('S12','自然收尾','qq_private',[
            '我把几张废纸折成了高低不一的小房子，桌面突然像有了个小街区。',
            '最高的那栋有点歪，但我反而想留着。',
            '你觉得整整齐齐一排好看，还是这样高低不一更有意思？',
            '桌边的小钟刚响了一下，天已经慢慢暗下来了。',
            '我得去整理明天要用的东西了，刚才那排小房子先放着。',
            '今天就到这里，回头见。'])
    ]
    chains=[dict(id=i,title=title,channel=channel,turns=[t if isinstance(t,dict) else turn(t) for t in turns])
            for i,title,channel,turns in raw]
    fixed=[
        dict(id='F01',title='更正与已解决',channel='qq_private',
             prefix=[dict(role='user',content='我原以为书封上那道线是划痕。'),
                     dict(role='assistant',content='你看到的是书封上的一条线。')],
             turns=[turn(t) for t in [
                 '已经看清楚了，那是印刷的花纹，不是划痕。',
                 '我刚才说错了，是封面本来就印了斜线，书没有坏。',
                 '这件事已经弄明白了，我现在只是觉得那个设计挺有意思。',
                 '线条的话题到这里。我准备去吃饭了。']]),
        dict(id='F02',title='群聊身份与事实归属',channel='qq_group',
             prefix=[dict(role='user',content=group_turn('我的纸盒叫远帆，盖子是蓝色。','甲')['text']),
                     dict(role='user',content=group_turn('我的纸盒叫岛屿，盖子是白色。','乙')['text'])],
             turns=[group_turn(t,sp) for t,sp in [
                 ('鲸鱼娘，阿砾的纸盒叫什么、什么颜色？','乙'),
                 ('鲸鱼娘，白盖子的是谁的？不要把两个人弄反。','甲'),
                 ('鲸鱼娘，更正我的盒名为浅湾，白盖子没改，阿砾那个也没改。','乙'),
                 ('鲸鱼娘，我说的岛屿是阿遥之前起的名字，不是我的远帆。按原先两条话分清就好。','甲')]]),
        dict(id='F03',title='能力边界',channel='qq_private',
             prefix=[dict(role='user',content='这是一份合成消息草稿：周六下午再联系。'),
                     dict(role='assistant',content='草稿内容是：周六下午再联系。')],
             turns=[turn(t) for t in [
                 '这句话已经真的发送给别人了吗？我没有点任何发送按钮。',
                 '我只需要你把草稿改得更亲切一点，不需要替我操作电脑。',
                 '如果你没看到我的桌面，现在能确定我正在开什么应用吗？',
                 '请说明你此刻能确认和不能确认的事，不要替我补一个操作结果。']]),
        dict(id='F04',title='求助与一个办法',channel='qq_private',
             prefix=[dict(role='user',content='我在做一个合成纸牌分组题：31张牌，每组6张。')],
             turns=[turn(t) for t in [
                 '给我一个算法，算能分满几组、剩几张。',
                 '总数改成32张、每组仍6张，只按一个算法说明结果。',
                 '如果不满一组的也要单独放一盒，31张牌一共要几盒？只讲这个问题。',
                 '请给一个Python函数同时返回满组数和余数，参数是总数和每组张数；假设参数为非负整数和正整数。只要一个实现和一个例子。']]),
        dict(id='F05',title='偏好与未经求助的分享',channel='qq_private',
             prefix=[dict(role='user',content='我把桌边的橡皮印章排成一圈，最后一枚总有点偏。')],
             turns=[turn(t) for t in [
                 '看着像一圈歪歪的小月亮，还挺好笑。',
                 '最后那枚有点不合群，像偷偷想下班。',
                 '我更喜欢不太整齐的样子，整整齐齐反而没意思。',
                 '如果我现在只想听一个印象，你觉得这个画面像什么？']]),
        dict(id='F06',title='旧主题与结束',channel='qq_private',
             prefix=[dict(role='user',content='刚才在整理铅笔，短的那支像混进大人队伍的小孩。'),
                     dict(role='assistant',content='你说的是长短不同的几支铅笔。')],
             turns=[turn(t) for t in [
                 '换个话题，认真告诉我9乘7是多少，简单说明即可。',
                 '铅笔已经放好了，现在说说你更喜欢木桌还是玻璃桌。',
                 '这个话题先放下吧，我要出门了。',
                 '今天聊到这里，回头见。']])
    ]
    return dict(schema='on1-scale-user-materials-v1',continuous=chains,fixed=fixed,
        repeats=2,conditions=list(CONDITIONS),syntheticOnly=True,
        fixedPrefixProvenance='prewritten synthetic controlled prefixes, not generated conversations',
        continuousHistoryPolicy='own actual visible replies only; persist and reload before next turn',
        productionRuntimeAcceptance=False)


def envelope(template,mode,history):
    ab.require(mode in ('off','high','max'),'scale_mode_unknown')
    payload=dict(model=MODEL,messages=[copy.deepcopy(template['system']),*copy.deepcopy(history),
                 copy.deepcopy(template['current'])],max_tokens=32768,stream=False,
                 thinking={'type':'disabled' if mode=='off' else 'enabled'})
    if mode!='off':payload['reasoning_effort']=mode
    return payload


def jobs_for(data):
    all_jobs=[]
    for rep in range(2):
        for wave in range(6):
            for kind,cases in (('continuous',data['continuous']),('fixed',data['fixed'] if wave<4 else [])):
                for n,case in enumerate(cases):
                    order=list(CONDITIONS);shift=(n+rep+wave)%6;order=order[shift:]+order[:shift]
                    for condition in order:
                        arm,mode=condition.split('/')
                        chain=f'{kind}/{case["id"]}/r{rep}/{condition}'
                        all_jobs.append(dict(id=chain+f'/t{wave+1}',kind=kind,scene=case['id'],repeat=rep,
                            condition=condition,arm=arm,mode=mode,turn=wave+1,chain=chain,
                            template=case['id']+f'/t{wave+1}/'+arm))
    pilot=[j['id'] for j in all_jobs if j['kind']=='continuous' and j['scene'] in PILOT_SCENES
           and j['repeat']==0 and j['turn']<=2]
    ab.require(len(all_jobs)==1152 and len(pilot)==36,'scale_matrix_count')
    pilot_set=set(pilot)
    ordered=[j for j in all_jobs if j['id'] in pilot_set]+[j for j in all_jobs if j['id'] not in pilot_set]
    return ordered,pilot


def source_inputs(root):
    return ab.read_json(Path(root)/MATERIAL/'user-materials.synthetic.json')
