package netplay {
    import flash.display.DisplayObject;
    import flash.display.MovieClip;
    import flash.utils.Dictionary;
    import flash.utils.describeType;
    import flash.utils.getQualifiedClassName;
    import flash.utils.Timer;

    /** Deterministic, read-only serialization of selected gameplay roots.
     * Callers select roots explicitly; do not pass Stage, sound or UI services.
     * Public sealed variables are included (for..in alone misses those in AS3).
     * Arbitrary accessors are deliberately never invoked.
     */
    public final class CanonicalState {
        private var references:Dictionary = new Dictionary();
        private var nodes:int = 0;
        private var maxNodes:int;
        private var maxDepth:int;

        public static function encode(value:*, nodeLimit:int = 20000, depthLimit:int = 32):String {
            return new CanonicalState(nodeLimit, depthLimit).visit(value, 0);
        }

        public function CanonicalState(nodeLimit:int, depthLimit:int) {
            maxNodes = nodeLimit;
            maxDepth = depthLimit;
        }

        private function quote(value:String):String { return JSON.stringify(value); }

        private function visit(value:*, depth:int):String {
            if (value === undefined) return "undefined";
            if (value === null) return "null";
            if (value is Boolean) return value ? "true" : "false";
            if (value is Number || value is int || value is uint) {
                if (isNaN(Number(value))) return "NaN";
                if (!isFinite(Number(value))) return Number(value) > 0 ? "+Infinity" : "-Infinity";
                return Number(value) == 0 ? "0" : String(value);
            }
            if (value is String) return quote(String(value));
            if (value is Function) return "function";
            if (depth > maxDepth) throw new Error("NETPLAY_STATE_DEPTH_LIMIT");
            if (references[value] !== undefined) return "ref:" + references[value];
            if (++nodes > maxNodes) throw new Error("NETPLAY_STATE_NODE_LIMIT");
            references[value] = nodes;
            var id:int = nodes;
            var type:String = getQualifiedClassName(value);
            if (value is Dictionary) throw new Error("NETPLAY_STATE_UNORDERED_DICTIONARY");
            var parts:Array = [];
            var i:int;
            if (value is Array || type.indexOf("__AS3__.vec::Vector.<") == 0) {
                for (i = 0; i < value.length; i++) parts.push(visit(value[i], depth + 1));
                return id + ":" + type + "[" + parts.join(",") + "]";
            }
            var keys:Array = [];
            var found:Dictionary = new Dictionary();
            var key:String;
            // describeType caches may be added by a caller, but the serializer
            // must never assign fields or invoke game methods to inspect state.
            for each (var variable:XML in describeType(value).variable) {
                key = String(variable.@name);
                if (String(variable.@uri) == "" && !(value[key] is Function)) {
                    found[key] = true; keys.push(key);
                }
            }
            for (key in value) {
                if (found[key] !== true && !(value[key] is Function)) {
                    found[key] = true; keys.push(key);
                }
            }
            if (value is DisplayObject) {
                for each (key in ["x", "y", "rotation", "scaleX", "scaleY", "visible"]) {
                    if (found[key] !== true) {found[key] = true; keys.push(key);}
                }
            }
            if (value is MovieClip && found["currentFrame"] !== true) keys.push("currentFrame");
            if (value is Timer) {
                for each (key in ["running", "currentCount", "repeatCount", "delay"]) {
                    if (found[key] !== true) keys.push(key);
                }
            }
            keys.sort();
            for each (key in keys) parts.push(quote(key) + ":" + visit(value[key], depth + 1));
            return id + ":" + type + "{" + parts.join(",") + "}";
        }
    }
}
