package android.content;

import java.io.File;
import java.lang.reflect.Proxy;

// This class exists only on the JVM contract runner's classpath, never in the app.
public class Context {
    public File getFilesDir() { return new File("."); }
    public SharedPreferences getSharedPreferences(String name, int mode) {
        return (SharedPreferences) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[] {SharedPreferences.class}, (instance, method, args) -> {
                if (method.getName().equals("getString")) return args[1];
                throw new AssertionError("Unexpected preference access: " + method.getName());
            });
    }
}
