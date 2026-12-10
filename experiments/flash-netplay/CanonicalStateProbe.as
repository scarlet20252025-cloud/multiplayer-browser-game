package {
    import flash.display.Sprite;
    import netplay.CanonicalState;
    [SWF(width="320",height="200",frameRate="30")]
    public final class CanonicalStateProbe extends Sprite {
        public function CanonicalStateProbe() {
            super();
            var a:Object = {z:2, a:1};
            var b:Object = {a:1, z:2};
            check(CanonicalState.encode(a) == CanonicalState.encode(b), "key order");
            var sealed:SealedState = new SealedState();
            var state:String = CanonicalState.encode(sealed);
            check(state.indexOf('"health":3') >= 0, "sealed variables");
            check(state.indexOf('dangerousGetter') < 0, "no game getters");
            var loop:Object = {};
            loop.self = loop;
            check(CanonicalState.encode(loop).indexOf("ref:1") >= 0, "cyclic references");
            check(CanonicalState.encode([NaN,Infinity,-Infinity,-0]) == "1:Array[NaN,+Infinity,-Infinity,0]", "number normalization");
            check(CanonicalState.encode([1,2]) != CanonicalState.encode([2,1]), "array order");
            var limited:Boolean = false;
            try { CanonicalState.encode({nested:{more:{}}},1); } catch(error:Error) {limited = error.message == "NETPLAY_STATE_NODE_LIMIT";}
            check(limited, "fail closed at node limit");
            trace("CANONICAL_STATE_PASS");
        }
        private function check(value:Boolean,label:String):void {
            if (!value) throw new Error("CANONICAL_STATE_FAIL: " + label);
        }
    }
}
    final class SealedState {
        public var health:int = 3;
        public function get dangerousGetter():int { throw new Error("MUTATING_GETTER_MUST_NOT_RUN"); }
    }
