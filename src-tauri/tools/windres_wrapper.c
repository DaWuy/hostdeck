#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <process.h>
#include <direct.h>

static const char* basename_of(const char* p) {
    const char* s1 = strrchr(p, '\\');
    const char* s2 = strrchr(p, '/');
    const char* s = s1 > s2 ? s1 : s2;
    return s ? s + 1 : p;
}

int main(int argc, char** argv) {
    const char* real_windres = getenv("NODEPILOT_REAL_WINDRES");
    if (!real_windres || !real_windres[0]) {
        fprintf(stderr, "NODEPILOT_REAL_WINDRES not set\n");
        return 1;
    }

    const char* inc_dir = NULL;
    for (int i = 1; i + 1 < argc; i++) {
        if (strcmp(argv[i], "--include-dir") == 0) {
            inc_dir = argv[i + 1];
            break;
        }
    }

    char** new_argv = (char**)calloc((size_t)argc + 4, sizeof(char*));
    new_argv[0] = "windres.exe";
    int out_i = 1;

    if (inc_dir && _chdir(inc_dir) == 0) {
        new_argv[out_i++] = "--use-temp-file";
        for (int i = 1; i < argc; i++) {
            if (strcmp(argv[i], "--include-dir") == 0 && i + 1 < argc) {
                new_argv[out_i++] = argv[i];
                new_argv[out_i++] = ".";
                i++;
            } else if ((strcmp(argv[i], "--input") == 0 || strcmp(argv[i], "--output") == 0) && i + 1 < argc) {
                new_argv[out_i++] = argv[i];
                new_argv[out_i++] = (char*)basename_of(argv[i + 1]);
                i++;
            } else {
                new_argv[out_i++] = argv[i];
            }
        }
    } else {
        for (int i = 1; i < argc; i++) {
            new_argv[out_i++] = argv[i];
        }
    }
    new_argv[out_i] = NULL;

    intptr_t rc = _spawnv(_P_WAIT, real_windres, (const char* const*)new_argv);
    free(new_argv);
    return (int)rc;
}
