package {
    import flash.display.Loader;
    import flash.display.Sprite;
    import flash.events.Event;
    import flash.events.IOErrorEvent;
    import flash.events.KeyboardEvent;
    import flash.net.URLLoader;
    import flash.net.URLLoaderDataFormat;
    import flash.net.URLRequest;
    import flash.system.ApplicationDomain;
    import flash.system.LoaderContext;
    import flash.utils.ByteArray;
    import flash.utils.getQualifiedClassName;
    import flash.utils.describeType;

    /**
     * 经典 Flash 的 AS3 宿主（参考 bomb-it 的 BombItSnapshotProbe）：
     * 用 ApplicationDomain 加载原版 SWF，再通过 getDefinition 读原版静态类，
     * 不修改原包、不依赖注入补丁。状态用 trace 输出，由页面/服务端抓取。
     */
    [SWF(width="550", height="400", frameRate="30", backgroundColor="#15181c")]
    public final class RetroHost extends Sprite {
        // 每款游戏的原版 Controller 类名不同，由页面参数 controller 指定。
        private var controllerName:String = "com.nitrome.beatemup.Controller";
        private static const FIGHTING:String = "com.nitrome.beatemup.FightingGameMain";
        private const movie:Loader = new Loader();
        private const domain:ApplicationDomain = new ApplicationDomain(ApplicationDomain.currentDomain);
        private var originalBytes:ByteArray;
        private var download:URLLoader;
        private var lastState:String = "";
        private var jumpedOnce:Boolean = false;
        private var tickCount:int = 0;
        private var lastBranchAt:int = -1000;
        private var levelRequested:Boolean = false;
        private var gameCreated:Boolean = false;
        // natural=1（默认）：不跳帧、不自己 new FightingGameMain，让原版时间轴
        // 走真实菜单 -> play_game -> the_game（帧脚本自己创建 myFightingGame）。
        // natural=0：旧行为（title_screen 直接 gotoAndStop(130) + 宿主构造）。
        private var natural:Boolean = true;
        // drive=1：宿主主动驱动（调原版 MainTimeline 的 retroDrive* 实例方法）。
        private var drive:Boolean = false;
        private var loadTick:int = 0;
        private var jumpTick:int = 0;
        private var scanIndex:int = 1;
        private var scanning:Boolean = false;

        public function RetroHost() {
            natural = (loaderInfo.parameters.natural != "0");
            drive = (loaderInfo.parameters.drive == "1");
            if (loaderInfo.parameters.controller) controllerName = String(loaderInfo.parameters.controller);
            trace("RETRO_HOST_CTOR url=" + (loaderInfo.parameters.originalUrl || "none") + " natural=" + natural + " drive=" + drive);
            download = new URLLoader();
            download.dataFormat = URLLoaderDataFormat.BINARY;
            download.addEventListener(Event.COMPLETE, onBytesReady);
            download.addEventListener(IOErrorEvent.IO_ERROR, onMovieError);
            var source:String = loaderInfo.parameters.originalUrl;
            if (!source) source = "double-edged-4399-key.swf";
            download.load(new URLRequest(source));
            addEventListener(Event.ENTER_FRAME, tick);
            stage.addEventListener(KeyboardEvent.KEY_DOWN, relayKey, false, 0, true);
            stage.addEventListener(KeyboardEvent.KEY_UP, relayKey, false, 0, true);
        }

        private var relayCount:int = 0;
        private var relaying:Boolean = false;
        private var descOnce:Boolean = false;

        private function relayKey(event:KeyboardEvent):void {
            // 关键：relay 自己也监听 stage，dispatch 出去的合成事件会再次进来，
            // 形成自我递归（一次按键放大成几十次）。用 reentrancy 标志阻断。
            if (relaying) return;
            relaying = true;
            relayCount++;
            if (relayCount % 20 == 1) trace("RETRO_RELAY " + event.type + " code=" + event.keyCode + " n=" + relayCount);
            var targets:Array = [movie.content, movie.content ? movie.content.stage : null, movie.content ? movie.content.parent : null, stage];
            for each (var target:* in targets) {
                if (target == null) continue;
                try {
                    target.dispatchEvent(new KeyboardEvent(event.type, true, false,
                        event.charCode, event.keyCode, event.keyLocation));
                } catch (error:Error) {
                }
            }
            relaying = false;
        }

        private function onBytesReady(event:Event):void {
            originalBytes = download.data as ByteArray;
            trace("RETRO_HOST_BYTES " + originalBytes.length);
            try {
                var context:LoaderContext = new LoaderContext(false, domain);
                // 把 authority 地址传给子 SWF（原版补丁用它切到服务端权威模式）。
                var authorityUrl:String = loaderInfo.parameters.authority;
                if (authorityUrl) {
                    context.parameters = {authority: authorityUrl, room: loaderInfo.parameters.room};
                }
                movie.loadBytes(originalBytes, context);
                addChild(movie);
                trace("RETRO_HOST_LOADED");
            } catch (error:Error) {
                trace("RETRO_HOST_ERR " + error.message);
            }
        }

        private function onMovieError(event:IOErrorEvent):void {
            trace("RETRO_HOST_FETCH_ERR " + event.text);
        }

        private function tick(event:Event):void {
            tickCount++;
            if (!domain.hasDefinition(controllerName)) return;
            try {
                var probeRoot:* = domain.getDefinition(controllerName).root;
                // ---- drive：绕开菜单/跨域静态访问，由原版类内部的实例方法推进 ----
                var driveTarget:* = probeRoot != null ? probeRoot : movie.content;
                if (drive && !gameCreated && driveTarget != null && tickCount % 60 == 0) {
                    try {
                        var readyNow:Boolean = false;
                        try {
                            readyNow = Boolean(driveTarget.retroDriveReady());
                        } catch (readyError:Error) {
                            readyNow = false;
                        }
                        if (readyNow) {
                            gameCreated = true;
                            loadTick = tickCount;
                            driveTarget.retroDriveJump();
                            trace("RETRO_DRIVE_JUMPED");
                        } else {
                            driveTarget.retroDriveLoad();
                            trace("RETRO_DRIVE_LOAD label=" + driveTarget.currentLabel);
                        }
                    } catch (driveError:Error) {
                        trace("RETRO_DRIVE_ERR " + driveError.message);
                    }
                }
                if (tickCount % 60 == 0) trace("RETRO_LABEL " + (probeRoot != null ? "[" + probeRoot.currentLabel + "]" : "null"));
                if (!natural && probeRoot != null && probeRoot.currentLabel == "title_screen" && !jumpedOnce) {
                    jumpedOnce = true;
                    lastBranchAt = tickCount;
                    trace("RETRO_HOST_BRANCH label=" + probeRoot.currentLabel);
                    probeRoot.gotoAndStop(130);
                    jumpTick = tickCount;
                    trace("RETRO_HOST_WAIT_LEVEL_CONTAINER");
                    return;
                }
                if (jumpedOnce && probeRoot != null && probeRoot.currentLabel == "the_game" && !gameCreated && tickCount - jumpTick > 3) {
                    jumpedOnce = true;
                    trace("RETRO_HOST_BRANCH label=" + probeRoot.currentLabel);
                    var branchController:Object = domain.getDefinition(controllerName);
                    var levelInfo:* = branchController.retroLevelInfo();
                    if (levelInfo == null) {
                        trace("RETRO_HOST_LOAD_LEVEL");
                        var levelType:Object = null;
                        var levelValue:* = null;
                        try {
                            levelType = domain.getDefinition("com.nitrome.beatemup.Level");
                            trace("RETRO_HOST_LEVEL_NEW_TRY");
                            levelValue = new levelType();
                            trace("RETRO_HOST_LEVEL_NEW_OK");
                        } catch (levelError:Error) {
                            trace("RETRO_HOST_LEVEL_ERR " + levelError.message);
                        }
                        try {
                            branchController.retroSetLevel(levelValue);
                            trace("RETRO_HOST_LEVEL_SET ok=" + (branchController.retroLevelInfo() != null));
                        } catch (setError:Error) {
                            trace("RETRO_HOST_LEVEL_SET_ERR " + setError.message);
                        }
                        levelRequested = true;
                        return;
                    }
                    var fgType:Object = domain.getDefinition(FIGHTING);
                    var branchGame:* = new fgType(probeRoot, 2);
                    probeRoot.myFightingGame = branchGame;
                    trace("RETRO_HOST_NEW_GAME ok cls=" + getQualifiedClassName(branchGame));
                    gameCreated = true;
                    probeRoot.gotoAndStop(130);
                    trace("RETRO_HOST_JUMP 130");
                }
            } catch (branchError:Error) {
                trace("RETRO_HOST_BRANCH_ERR " + branchError.message);
            }
            if (scanning) {
                try {
                    var scanRoot:* = domain.getDefinition(controllerName).root;
                    if (scanRoot != null) {
                        scanRoot.gotoAndStop(scanIndex);
                        trace("RETRO_SCAN " + scanIndex + " label=" + (scanRoot.currentLabel != null ? scanRoot.currentLabel : "null"));
                        scanIndex++;
                        if (scanIndex > 133) scanning = false;
                    }
                } catch (scanError:Error) {
                    trace("RETRO_SCAN_ERR " + scanError.message);
                }
                return;
            }
            try {
                var stateController:Object = domain.getDefinition(controllerName);
                var root:* = stateController.root;
                if (root == null) root = movie.content;
                if (root == null) return;
                // p1Character/p2Character 在原版里是 internal，宿主跨域读会 #1069；
                // 走原版类内部提供的 public 快照方法。
                var snapshot:String = "";
                try {
                    snapshot = String(root.retroGameSnapshot());
                } catch (snapshotError:Error) {
                    snapshot = "";
                }
                var stateLabel:String = root.currentLabel != null ? String(root.currentLabel) : "null";
                var state:String;
                if (snapshot == "" || snapshot == "null") {
                    state = "menu:" + stateLabel;
                } else {
                    state = "game:" + stateLabel + "/" + snapshot;
                }
                if (state != lastState) {
                    lastState = state;
                    trace("RETRO_STATE " + state);
                    // 菜单由房间决定：进入 title_screen 后直接跳到 the_game，
                    // 跳过需要键盘/鼠标的菜单（Loader 内的输入无法转发）。
                    if (!natural && root.currentLabel == "title_screen" && !jumpedOnce) {
                        jumpedOnce = true;
                        scanning = true;
                        scanIndex = 126;
                    }
                }
                // natural 模式下的探针：确认 root 上到底有什么，帮助定位
                // myFightingGame / levelContainer 在哪个时刻出现。
                if (natural && !descOnce) {
                    descOnce = true;
                    try {
                        var typeInfo:XML = describeType(stateController);
                        var memberNames:Array = [];
                        for each (var member:XML in typeInfo.variable) memberNames.push(String(member.@name));
                        for each (var method:XML in typeInfo.method) memberNames.push(String(method.@name) + "()");
                        trace("RETRO_DESC n=" + memberNames.length + " " + memberNames.slice(0, 40).join(","));
                    } catch (descError:Error) {
                        trace("RETRO_DESC_ERR " + descError.message);
                    }
                }
                if (natural && tickCount % 120 == 0) {
                    var probeGame:* = null;
                    try { probeGame = root.myFightingGame; } catch (probeError:Error) {}
                    trace("RETRO_PROBE label=" + root.currentLabel
                        + " game=" + (probeGame == null ? "null" : getQualifiedClassName(probeGame))
                        + " levelContainer=" + (root.levelContainer == null ? "null" : "ok")
                        + " children=" + root.numChildren);
                }
            } catch (error:Error) {
                trace("RETRO_STATE_ERR " + error.message);
            }
        }
    }
}