#define _POSIX_C_SOURCE 200809L
#include "lvgl.h"
#include <json-c/json.h>
#include <linux/input.h>
#include <sys/ioctl.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define MAX_WIDGETS 512
typedef struct {
    char id[80];
    char type[24];
    lv_obj_t *object;
    lv_obj_t *label;
    lv_chart_series_t *series;
} widget_t;
static widget_t widgets[MAX_WIDGETS];
static size_t widget_count;
static lv_obj_t *keyboard;
static bool keyboard_layout;
static lv_area_t keyboard_saved[MAX_WIDGETS];
static lv_indev_t *pointer;
static int touch_fd=-1, touch_x, touch_y, touch_slot, touch_max_x=479, touch_max_y=639;
static lv_indev_state_t touch_state=LV_INDEV_STATE_RELEASED;
static void read_touch(lv_indev_t *indev,lv_indev_data_t *data) {
    (void)indev;
    struct input_event input;
    while(read(touch_fd,&input,sizeof(input))==sizeof(input)) {
        if(input.type==EV_ABS) {
            if(input.code==ABS_MT_SLOT)touch_slot=input.value;
            if(touch_slot==0) {
                if(input.code==ABS_X || input.code==ABS_MT_POSITION_X)touch_x=input.value;
                if(input.code==ABS_Y || input.code==ABS_MT_POSITION_Y)touch_y=input.value;
                if(input.code==ABS_MT_TRACKING_ID)touch_state=input.value<0?LV_INDEV_STATE_RELEASED:LV_INDEV_STATE_PRESSED;
            }
        }
        if(input.type==EV_KEY && input.code==BTN_TOUCH)touch_state=input.value?LV_INDEV_STATE_PRESSED:LV_INDEV_STATE_RELEASED;
        if(input.type==EV_SYN && input.code==SYN_REPORT){data->continue_reading=true;break;}
    }
    /* Supply physical panel coordinates; LVGL applies display rotation exactly once. */
    data->point.x=touch_x*479/(touch_max_x?touch_max_x:479);
    data->point.y=touch_y*639/(touch_max_y?touch_max_y:639);
    data->state=touch_state;
}
static lv_display_t *display;
static bool drm_display;
extern void whisplay_drm_resize(lv_display_t *display);
extern void whisplay_drm_capture(lv_display_t *display, const char *path);
static lv_font_t *fonts[49][2];
static lv_font_t *cjk_fonts[49];
static int touch_start_x;
static const char *font_path;
static volatile sig_atomic_t running = 1, take_snapshot;
static bool applying;
static lv_obj_t *pager;
static int pager_index=-1, pager_target, drag_x, drag_y;
static bool pager_dragging, pager_tracking, pager_animating, pointer_down, edge_swiping;
static void pager_position(void *obj,int32_t x) {lv_obj_set_x(obj,x);}
static void pager_finished(lv_anim_t *anim) {
    (void)anim;
    pager_animating=false;
    pager_index=pager_target;
    printf("{\"event\":\"page\",\"index\":%d}\n",pager_index);
    fflush(stdout);
}
static void pager_poll(void) {
    if(!pointer) return;
    bool down=lv_indev_get_state(pointer)==LV_INDEV_STATE_PRESSED;
    lv_point_t point;lv_indev_get_point(pointer,&point);
    if(down && !pointer_down) {
        touch_start_x=point.x;
        drag_x=point.x;drag_y=point.y;
        pager_dragging=false;edge_swiping=false;
        pager_tracking=pager && pager_index>=0 && !pager_animating && point.y>=lv_obj_get_y(pager);
        /* Do not steal recording, input, slider or switch gestures. */
        for(size_t i=0;pager_tracking && i<widget_count;i++) {
            widget_t *w=&widgets[i];
            if(strcmp(w->id,"record") && strcmp(w->id,"voice") && strcmp(w->type,"slider") && strcmp(w->type,"switch") && strcmp(w->type,"textarea"))continue;
            lv_area_t area;lv_obj_get_coords(w->object,&area);
            if(point.x>=area.x1 && point.x<=area.x2 && point.y>=area.y1 && point.y<=area.y2)pager_tracking=false;
        }
    }
    if(down && pager_index<0 && drag_x<=28 && point.x-drag_x>=8 && abs(point.x-drag_x)>abs(point.y-drag_y))edge_swiping=true;
    if(!down && pointer_down && pager_index<0) {
        int dx=point.x-drag_x,dy=point.y-drag_y;
        const char *direction=NULL;
        if(abs(dx)>=52 && abs(dx)*4>abs(dy)*5)direction=dx>0?"right":"left";
        else if(abs(dy)>=52 && abs(dy)*4>abs(dx)*5)direction=dy>0?"down":"up";
        if(direction) {
            printf("{\"event\":\"swipe\",\"direction\":\"%s\",\"startX\":%d}\n",direction,drag_x);
            fflush(stdout);
        }
    }
    if(down && pager_tracking) {
        int dx=point.x-drag_x,dy=point.y-drag_y;
        if(!pager_dragging && (abs(dx)>=8 || abs(dy)>=8)) {
            if(abs(dx)<=abs(dy))pager_tracking=false;
            else pager_dragging=true;
        }
        if(pager_dragging) {
            int width=lv_display_get_horizontal_resolution(display);
            int x=-pager_index*width+dx;
            if(x>0)x=0;
            if(x < -width)x=-width;
            lv_obj_set_x(pager,x);
        }
    }
    if(!down && pointer_down && pager_tracking && pager_dragging) {
        int width=lv_display_get_horizontal_resolution(display);
        int distance=lv_obj_get_x(pager)+pager_index*width;
        pager_target=pager_index;
        int threshold=width*18/100;if(threshold>60)threshold=60;
        if(pager_index==0 && distance<=-threshold)pager_target=1;
        if(pager_index==1 && distance>=threshold)pager_target=0;
        lv_anim_t anim;lv_anim_init(&anim);lv_anim_set_var(&anim,pager);
        lv_anim_set_values(&anim,lv_obj_get_x(pager),-pager_target*width);
        lv_anim_set_duration(&anim,180);lv_anim_set_exec_cb(&anim,pager_position);
        lv_anim_set_path_cb(&anim,lv_anim_path_ease_out);
        lv_anim_set_completed_cb(&anim,pager_finished);
        pager_animating=true;lv_anim_start(&anim);
        pager_tracking=false;
    }
    pointer_down=down;
}
static json_object *deferred_scene;

static json_object *field(json_object *o, const char *name) {
    json_object *v = NULL;
    if (o) json_object_object_get_ex(o, name, &v);
    return v;
}
static const char *string(json_object *o, const char *name, const char *fallback) {
    json_object *v = field(o, name);
    return v && json_object_is_type(v, json_type_string) ? json_object_get_string(v) : fallback;
}
static int number(json_object *o, const char *name, int fallback) {
    json_object *v = field(o, name);
    return v ? json_object_get_int(v) : fallback;
}
static lv_color_t color(json_object *o, const char *name, unsigned fallback) {
    const char *s = string(o, name, "");
    return lv_color_hex(s[0] == '#' && strlen(s) == 7 ? strtoul(s + 1, NULL, 16) : fallback);
}
static uint32_t ticks(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint32_t)((uint64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000);
}
static void log_message(lv_log_level_t level, const char *text) {
    (void)level;
    fprintf(stderr, "%s", text);
}
static void stop(int sig) {
    if (sig == SIGUSR1) take_snapshot = 1;
    else running = 0;
}
static void event(widget_t *w, const char *kind) {
    json_object *o = json_object_new_object();
    json_object_object_add(o, "event", json_object_new_string(kind));
    json_object_object_add(o, "id", json_object_new_string(w->id));
    if (!strcmp(w->type, "slider")) json_object_object_add(o, "value", json_object_new_int(lv_slider_get_value(w->object)));
    if (!strcmp(w->type, "switch")) json_object_object_add(o, "value", json_object_new_int(lv_obj_has_state(w->object, LV_STATE_CHECKED)));
    if (!strcmp(w->type, "dropdown")) json_object_object_add(o, "value", json_object_new_int(lv_dropdown_get_selected(w->object)));
    if (!strcmp(w->type, "textarea")) json_object_object_add(o, "text", json_object_new_string(lv_textarea_get_text(w->object)));
    puts(json_object_to_json_string_ext(o, JSON_C_TO_STRING_PLAIN));
    fflush(stdout);
    json_object_put(o);
}
static void keyboard_close(void) {
    if(keyboard)lv_obj_add_flag(keyboard,LV_OBJ_FLAG_HIDDEN);
    if(!keyboard_layout)return;
    keyboard_layout=false;
    for(size_t i=0;i<widget_count;i++) {
        lv_area_t *r=&keyboard_saved[i];
        lv_obj_set_pos(widgets[i].object,r->x1,r->y1);
        lv_obj_set_size(widgets[i].object,r->x2,r->y2);
        if(!strcmp(widgets[i].id,"panel"))lv_obj_scroll_to_y(widgets[i].object,0,LV_ANIM_OFF);
    }
}
static void keyboard_open(lv_obj_t *textarea) {
    if(!keyboard)return;
    lv_keyboard_set_textarea(keyboard,textarea);
    if(!keyboard_layout) {
        for(size_t i=0;i<widget_count;i++) {
            lv_obj_t *o=widgets[i].object;
            keyboard_saved[i]=(lv_area_t){lv_obj_get_x(o),lv_obj_get_y(o),lv_obj_get_width(o),lv_obj_get_height(o)};
        }
        keyboard_layout=true;
        int available=lv_display_get_vertical_resolution(display)-lv_obj_get_height(keyboard);
        for(size_t i=0;i<widget_count;i++) {
            lv_obj_t *o=widgets[i].object;const char *id=widgets[i].id;
            if(!strcmp(id,"panel")){lv_obj_set_y(o,0);lv_obj_set_height(o,available);}
            if(!strcmp(id,"app_messages"))lv_obj_set_height(o,LV_MAX(40,available-lv_obj_get_y(o)-64));
            if(!strcmp(id,"prompt") || !strcmp(id,"voice") || !strcmp(id,"send"))lv_obj_set_y(o,available-64);
            if(available<300) {
                if(!strcmp(id,"name_caption"))lv_obj_set_y(o,64);
                if(!strcmp(id,"app_name")){lv_obj_set_y(o,86);lv_obj_set_height(o,38);}
                if(!strcmp(id,"icon_caption") || !strcmp(id,"color_caption"))lv_obj_set_y(o,132);
                if(!strcmp(id,"app_icon") || !strcmp(id,"app_color") || !strcmp(id,"preview")) {
                    lv_obj_set_y(o,154);lv_obj_set_height(o,36);
                }
                if(!strcmp(id,"save_app") || !strcmp(id,"delete_app"))lv_obj_set_y(o,available-50);
            }
        }
    }
    lv_obj_remove_flag(keyboard,LV_OBJ_FLAG_HIDDEN);
    lv_obj_move_foreground(keyboard);
    lv_obj_update_layout(lv_screen_active());
    lv_obj_scroll_to_view(textarea,LV_ANIM_OFF);
}
static void keyboard_event(lv_event_t *e) {
    if(lv_event_get_code(e)==LV_EVENT_READY || lv_event_get_code(e)==LV_EVENT_CANCEL)keyboard_close();
}
static void pointer_event(lv_event_t *e) {
    lv_event_code_t code=lv_event_get_code(e);
    if(code==LV_EVENT_PRESSED || code==LV_EVENT_RELEASED || code==LV_EVENT_PRESSING)pager_poll();
}
static void widget_event(lv_event_t *e) {
    if(lv_event_get_code(e)==LV_EVENT_PRESSING)pager_poll();
    if (applying || pager_dragging || pager_animating || edge_swiping) return;
    widget_t *w = lv_event_get_user_data(e);
    lv_event_code_t code = lv_event_get_code(e);
    if (code == LV_EVENT_FOCUSED && !strcmp(w->type, "textarea")) {
        keyboard_open(w->object);
    }
    if (code == LV_EVENT_PRESSED) event(w, "press");
    if (code == LV_EVENT_RELEASED || code == LV_EVENT_PRESS_LOST) event(w, "release");
    if (code == LV_EVENT_CLICKED) event(w, "click");
    if (code == LV_EVENT_LONG_PRESSED) event(w,"long");
    if (code == LV_EVENT_VALUE_CHANGED) event(w, "change");
}
static const lv_font_t *font(int size, bool bold) {
    if (size < 12) size = 12;
    if (size > 48) size = 48;
    if (!fonts[size][bold]) {
        const char *latin=bold?"/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf":"/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
        if (access(latin,R_OK)!=0) latin=font_path;
        if (latin) fonts[size][bold]=lv_freetype_font_create(latin,LV_FREETYPE_FONT_RENDER_MODE_BITMAP,size,LV_FREETYPE_FONT_STYLE_NORMAL);
        if (fonts[size][bold] && font_path && strcmp(latin,font_path)) {
            if (!cjk_fonts[size]) cjk_fonts[size]=lv_freetype_font_create(font_path,LV_FREETYPE_FONT_RENDER_MODE_BITMAP,size,LV_FREETYPE_FONT_STYLE_NORMAL);
            fonts[size][bold]->fallback=cjk_fonts[size];
        }
    }
    return fonts[size][bold]?fonts[size][bold]:LV_FONT_DEFAULT;
}
static void set_widget(widget_t *w, json_object *spec) {
    lv_obj_t *o = w->object;
    if(field(spec,"x"))lv_obj_set_x(o,number(spec,"x",0));
    if(field(spec,"y"))lv_obj_set_y(o,number(spec,"y",0));
    if(field(spec,"w"))lv_obj_set_width(o,number(spec,"w",100));
    if(field(spec,"h"))lv_obj_set_height(o,number(spec,"h",40));
    json_object *text = field(spec, "text"), *value = field(spec, "value");
    if (text) {
        const char *s = json_object_get_string(text);
        if (!strcmp(w->type, "label")) lv_label_set_text(o, s);
        else if (!strcmp(w->type, "scrolltext")) { lv_label_set_text(w->label, s); lv_obj_scroll_to_y(o, LV_COORD_MAX, LV_ANIM_OFF); }
        else if (!strcmp(w->type, "button")) lv_label_set_text(w->label, s);
        else if (!strcmp(w->type, "textarea")) lv_textarea_set_text(o, s);
    }
    if (!strcmp(w->type, "image") && field(spec,"path")) {
        const char *path=string(spec,"path","");
        if (path[0]=='A' && path[1]==':') {
            lv_image_set_src(o,path);
            lv_image_header_t header;
            if (lv_image_decoder_get_info(path,&header)==LV_RESULT_OK && header.w && header.h) {
                lv_obj_update_layout(o);
                unsigned sx=lv_obj_get_width(o)*256/header.w, sy=lv_obj_get_height(o)*256/header.h;
                lv_image_set_scale(o,sx<sy?sx:sy);
            }
        }
    }
    if(!strcmp(w->type,"textarea") && field(spec,"placeholder"))
        lv_textarea_set_placeholder_text(o,string(spec,"placeholder",""));
    if (value) {
        int v = json_object_get_int(value);
        if (!strcmp(w->type, "slider")) lv_slider_set_value(o, v, LV_ANIM_OFF);
        if (!strcmp(w->type, "bar")) lv_bar_set_value(o, v, LV_ANIM_OFF);
        if (!strcmp(w->type, "switch")) {
            if (v) lv_obj_add_state(o, LV_STATE_CHECKED);
            else lv_obj_remove_state(o, LV_STATE_CHECKED);
        }
        if (!strcmp(w->type, "dropdown")) lv_dropdown_set_selected(o, v);
    }
    if (field(spec, "color")) lv_obj_set_style_text_color(o, color(spec, "color", 0xe1e8ef), 0);
    if (field(spec, "background")) lv_obj_set_style_bg_color(o, color(spec, "background", 0x1c2938), 0);
    json_object *points = field(spec, "points");
    if (points && !strcmp(w->type, "chart") && w->series) {
        size_t count = json_object_array_length(points);
        if (count > 200) count = 200;
        lv_chart_set_point_count(o, count ? count : 1);
        for (size_t n = 0; n < count; n++)
            lv_chart_set_value_by_id(o, w->series, n, json_object_get_int(json_object_array_get_idx(points, n)));
        lv_chart_refresh(o);
    }
}
/* Shared dark defaults also cover popup lists and the on-screen keyboard. */
static void dark_dropdown(lv_event_t *e) {
    lv_obj_t *list = lv_dropdown_get_list(lv_event_get_target(e));
    if(!list) return;
    lv_obj_set_style_bg_color(list,lv_color_hex(0x18253a),LV_PART_MAIN);
    lv_obj_set_style_bg_opa(list,LV_OPA_COVER,LV_PART_MAIN);
    lv_obj_set_style_text_color(list,lv_color_hex(0xe4ecf4),LV_PART_MAIN);
    lv_obj_set_style_border_color(list,lv_color_hex(0x405573),LV_PART_MAIN);
    lv_obj_set_style_border_width(list,1,LV_PART_MAIN);
    lv_obj_set_style_radius(list,10,LV_PART_MAIN);
    lv_obj_set_style_pad_all(list,8,LV_PART_MAIN);
    lv_obj_set_style_text_line_space(list,12,LV_PART_MAIN);
    lv_obj_set_style_text_font(list,lv_obj_get_style_text_font(lv_event_get_target(e),0),LV_PART_MAIN);
    lv_obj_set_style_bg_color(list,lv_color_hex(0x21364a),LV_PART_SELECTED);
    lv_obj_set_style_bg_opa(list,LV_OPA_COVER,LV_PART_SELECTED);
    lv_obj_set_style_text_color(list,lv_color_hex(0x92ead5),LV_PART_SELECTED);
    lv_obj_set_style_bg_color(list,lv_color_hex(0x2d495c),LV_PART_SELECTED|LV_STATE_PRESSED);
}
static void dark_control(lv_obj_t *o,const char *type) {
    if(!strcmp(type,"dropdown") || !strcmp(type,"textarea")) {
        lv_obj_set_style_bg_color(o,lv_color_hex(0x18253a),0);
        lv_obj_set_style_bg_opa(o,LV_OPA_COVER,0);
        lv_obj_set_style_border_color(o,lv_color_hex(0x405573),0);
        lv_obj_set_style_border_width(o,1,0);
        lv_obj_set_style_border_color(o,lv_color_hex(0x92ead5),LV_STATE_FOCUSED);
    }
    if(!strcmp(type,"dropdown")) {
        lv_obj_add_event_cb(o,dark_dropdown,LV_EVENT_READY,NULL);
        lv_obj_set_style_bg_color(o,lv_color_hex(0x21364a),LV_STATE_PRESSED);
    }
    if(!strcmp(type,"textarea")) {
        lv_obj_set_style_text_color(o,lv_color_hex(0x7f8a99),LV_PART_TEXTAREA_PLACEHOLDER);
        lv_obj_set_style_bg_color(o,lv_color_hex(0x44f28a),LV_PART_CURSOR);
        lv_obj_set_style_text_color(o,lv_color_hex(0x0b1016),LV_PART_SELECTED);
        lv_obj_set_style_bg_color(o,lv_color_hex(0x92ead5),LV_PART_SELECTED);
    }
    if(!strcmp(type,"slider") || !strcmp(type,"switch") || !strcmp(type,"bar")) {
        lv_obj_set_style_bg_color(o,lv_color_hex(!strcmp(type,"switch")?0x4a5565:0x303b49),LV_PART_MAIN);
        lv_obj_set_style_bg_opa(o,LV_OPA_COVER,LV_PART_MAIN);
        lv_obj_set_style_radius(o,LV_RADIUS_CIRCLE,LV_PART_MAIN);
        lv_obj_set_style_bg_color(o,lv_color_hex(0x44f28a),LV_PART_INDICATOR);
        lv_obj_set_style_bg_color(o,lv_color_hex(0x44f28a),LV_PART_INDICATOR|LV_STATE_CHECKED);
        lv_obj_set_style_bg_color(o,lv_color_hex(!strcmp(type,"switch")?0xffffff:0x44f28a),LV_PART_KNOB);
        lv_obj_set_style_radius(o,LV_RADIUS_CIRCLE,LV_PART_KNOB);
        lv_obj_set_style_shadow_width(o,0,LV_PART_KNOB);
        lv_obj_set_style_pad_all(o,!strcmp(type,"switch")?-3:12,LV_PART_KNOB);
    }
    lv_obj_set_style_bg_color(o,lv_color_hex(0x465875),LV_PART_SCROLLBAR);
}
static void scene(json_object *spec) {
    if (pointer && lv_indev_get_state(pointer) == LV_INDEV_STATE_PRESSED) {
        if (deferred_scene) json_object_put(deferred_scene);
        deferred_scene = json_object_get(spec);
        return;
    }
    int chat_scroll=0;
    bool chat_follow=true;
    for(size_t i=0;i<widget_count;i++)if(!strcmp(widgets[i].id,"chat_messages")) {
        lv_obj_update_layout(widgets[i].object);
        chat_scroll=lv_obj_get_scroll_y(widgets[i].object);
        chat_follow=lv_obj_get_scroll_bottom(widgets[i].object)<=32;
    }
    applying = true;
    keyboard = NULL;keyboard_layout=false;
    if(pager)lv_anim_delete(pager,NULL);
    pager=NULL;pager_tracking=false;pager_dragging=false;pager_animating=false;edge_swiping=false;
    pager_index=number(spec,"pager",-1);
    lv_obj_clean(lv_screen_active());
    widget_count = 0;
    lv_obj_set_style_bg_color(lv_screen_active(), color(spec, "background", 0x0b1016), 0);
    lv_obj_remove_flag(lv_screen_active(),LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_text_color(lv_screen_active(), lv_color_hex(0xe1e8ef), 0);
    lv_obj_set_style_pad_all(lv_screen_active(), 0, 0);
    lv_obj_set_style_text_font(lv_screen_active(), font(20,false), 0);
    json_object *list = field(spec, "widgets");
    size_t count = list ? json_object_array_length(list) : 0;
    for (size_t n = 0; n < count && widget_count < MAX_WIDGETS; n++) {
        json_object *item = json_object_array_get_idx(list, n);
        const char *type = string(item, "type", "label");
        widget_t *w = &widgets[widget_count];
        memset(w, 0, sizeof(*w));
        snprintf(w->id, sizeof(w->id), "%s", string(item, "id", ""));
        snprintf(w->type, sizeof(w->type), "%s", type);
        lv_obj_t *parent=lv_screen_active();
        const char *parent_id=string(item,"parent","");
        for(size_t j=0;j<widget_count;j++) if(!strcmp(widgets[j].id,parent_id)) parent=widgets[j].object;
        lv_obj_t *o = NULL;
        if (!strcmp(type,"box") || !strcmp(type,"container") || !strcmp(type,"gradient")) {
            o=lv_obj_create(parent);
            lv_obj_set_style_pad_all(o,0,0);
            lv_obj_set_style_border_width(o,0,0);
            if (strcmp(type,"container")) lv_obj_remove_flag(o,LV_OBJ_FLAG_SCROLLABLE);
            else lv_obj_set_scroll_dir(o,LV_DIR_VER);
            if(!strcmp(type,"gradient")) {
                lv_obj_set_style_bg_color(o,lv_color_black(),0);
                lv_obj_set_style_bg_grad_color(o,lv_color_black(),0);
                lv_obj_set_style_bg_grad_dir(o,LV_GRAD_DIR_HOR,0);
                lv_obj_set_style_bg_main_opa(o,217,0);
                lv_obj_set_style_bg_grad_opa(o,0,0);
                lv_obj_set_style_bg_grad_stop(o,224,0);
            }
        }
        else if (!strcmp(type,"hit") || !strcmp(type,"imagebutton")) {
            o=lv_button_create(parent);
            lv_obj_remove_style_all(o);
            lv_obj_set_style_bg_opa(o,LV_OPA_TRANSP,0);
            if (!strcmp(type,"imagebutton")) {
                w->label=lv_image_create(o);
                const char *icon=string(item,"icon","");
                if(icon[0]=='A' && icon[1]==':')lv_image_set_src(w->label,icon);
                lv_obj_center(w->label);
                lv_obj_set_style_transform_scale(o,236,LV_STATE_PRESSED);
            }
        }
        else if (!strcmp(type, "spinner")) {
            o = lv_spinner_create(parent);
            lv_spinner_set_anim_params(o, 900, 160);
            lv_obj_set_style_arc_width(o, 2, LV_PART_MAIN);
            lv_obj_set_style_arc_width(o, 2, LV_PART_INDICATOR);
            lv_obj_set_style_arc_color(o, color(item, "color", 0x92ead5), LV_PART_MAIN);
            lv_obj_set_style_arc_opa(o, LV_OPA_20, LV_PART_MAIN);
            lv_obj_set_style_arc_color(o, color(item, "color", 0x92ead5), LV_PART_INDICATOR);
            lv_obj_set_style_arc_rounded(o, true, LV_PART_INDICATOR);
            lv_obj_remove_flag(o, LV_OBJ_FLAG_CLICKABLE | LV_OBJ_FLAG_SCROLLABLE);
        }
        else if (!strcmp(type, "label")) { o = lv_label_create(parent); lv_label_set_long_mode(o, LV_LABEL_LONG_WRAP); }
        else if (!strcmp(type, "scrolltext")) {
            o=lv_obj_create(parent);
            lv_obj_set_style_bg_opa(o,LV_OPA_TRANSP,0);
            lv_obj_set_style_border_width(o,0,0);
            lv_obj_set_style_pad_all(o,0,0);
            w->label=lv_label_create(o);
            lv_obj_set_width(w->label,number(item,"w",440));
            lv_label_set_long_mode(w->label,LV_LABEL_LONG_WRAP);
        }
        else if (!strcmp(type, "button")) { o = lv_button_create(parent); w->label = lv_label_create(o); lv_obj_center(w->label); }
        else if (!strcmp(type, "slider")) { o = lv_slider_create(parent); lv_slider_set_range(o, number(item,"min",0), number(item,"max",100)); }
        else if (!strcmp(type, "bar")) { o = lv_bar_create(parent); lv_bar_set_range(o, number(item,"min",0), number(item,"max",100)); }
        else if (!strcmp(type, "switch")) o = lv_switch_create(parent);
        else if (!strcmp(type, "textarea")) { o = lv_textarea_create(parent); lv_textarea_set_max_length(o, 4000); }
        else if (!strcmp(type, "dropdown")) {
            o = lv_dropdown_create(parent);
            lv_dropdown_set_symbol(o,"▾");
            json_object *options = field(item, "options");
            lv_dropdown_clear_options(o);
            for (size_t j=0; options && j<json_object_array_length(options); j++)
                lv_dropdown_add_option(o,json_object_get_string(json_object_array_get_idx(options,j)),LV_DROPDOWN_POS_LAST);
        }
        else if (!strcmp(type, "chart")) {
            o = lv_chart_create(parent);
            lv_chart_set_range(o,LV_CHART_AXIS_PRIMARY_Y,number(item,"min",0),number(item,"max",100));
            w->series=lv_chart_add_series(o,color(item,"color",0x3ccfb5),LV_CHART_AXIS_PRIMARY_Y);
        }
        else if (!strcmp(type, "image")) {
            o = lv_image_create(parent);
            /* The controller supplies only host-resolved local image paths. */
            const char *path = string(item,"path","");
            if (path[0] == 'A' && path[1] == ':') lv_image_set_src(o,path);
        }
        if (!o) continue;
        if ((!strcmp(type,"button") || !strcmp(type,"textarea")) && field(item,"border"))
            lv_obj_remove_style_all(o);
        lv_obj_set_style_shadow_width(o,0,LV_PART_MAIN);
        lv_obj_set_style_outline_width(o,0,LV_PART_MAIN);
        lv_obj_set_style_shadow_width(o,0,LV_STATE_FOCUSED);
        dark_control(o,type);
        w->object = o;
        if(!strcmp(w->id,"pager"))pager=o;
        lv_obj_set_pos(o,number(item,"x",0),number(item,"y",0));
        lv_obj_set_size(o,number(item,"w",100),number(item,"h",40));
        lv_obj_set_style_text_font(o,font(number(item,"font",20),number(item,"weight",400)>=600),0);
        lv_obj_set_style_text_color(o,color(item,"color",0xe1e8ef),0);
        lv_obj_set_style_radius(o,number(item,"radius",(!strcmp(type,"switch") || !strcmp(type,"slider") || !strcmp(type,"bar"))?LV_RADIUS_CIRCLE:0),0);
        lv_obj_set_style_pad_all(o,number(item,"padding",0),0);
        lv_obj_set_style_text_align(o,!strcmp(string(item,"align","left"),"center")?LV_TEXT_ALIGN_CENTER:!strcmp(string(item,"align","left"),"right")?LV_TEXT_ALIGN_RIGHT:LV_TEXT_ALIGN_LEFT,0);
        if(field(item,"opacity"))lv_obj_set_style_bg_opa(o,number(item,"opacity",255),0);
        if(field(item,"lineSpace"))lv_obj_set_style_text_line_space(o,number(item,"lineSpace",0),0);
        if(field(item,"background")) {
            lv_obj_set_style_bg_color(o,color(item,"background",0x0b1016),0);
            if(!field(item,"opacity"))lv_obj_set_style_bg_opa(o,LV_OPA_COVER,0);
        }
        if(field(item,"border")) {
            lv_obj_set_style_border_width(o,number(item,"borderWidth",1),0);
            lv_obj_set_style_border_color(o,color(item,"border",0x304052),0);
        }
        if(!strcmp(type,"label"))lv_obj_remove_flag(o,LV_OBJ_FLAG_CLICKABLE);
        if ((!strcmp(type,"button") || !strcmp(type,"textarea") || !strcmp(type,"chart")) && !field(item,"border")) {
            lv_obj_set_style_bg_color(o,color(item,"background",0x1c2938),0);
            lv_obj_set_style_border_width(o,1,0);
            lv_obj_set_style_border_color(o,lv_color_hex(0x304052),0);
            lv_obj_set_style_shadow_width(o,0,0);
        }
        if (w->label && !strcmp(type,"button")) {
            lv_obj_set_width(w->label,number(item,"w",100)-12);
            lv_obj_set_style_text_align(w->label,LV_TEXT_ALIGN_CENTER,0);
            lv_label_set_long_mode(w->label,LV_LABEL_LONG_DOT);
        }
        lv_obj_add_flag(o,LV_OBJ_FLAG_GESTURE_BUBBLE);
        lv_obj_add_event_cb(o,widget_event,LV_EVENT_ALL,w);
        set_widget(w,item);
        if(!strcmp(type,"imagebutton") && w->label) {
            lv_image_header_t header;
            const char *icon=string(item,"icon","");
            if(lv_image_decoder_get_info(icon,&header)==LV_RESULT_OK && header.w && header.h) {
                int scale=number(item,"w",44)*256/header.w;
                int sy=number(item,"h",44)*256/header.h;if(sy<scale)scale=sy;
                lv_image_set_scale(w->label,scale);lv_obj_center(w->label);
            }
        }
        widget_count++;
    }
    keyboard=lv_keyboard_create(lv_screen_active());
    lv_obj_set_size(keyboard,lv_display_get_horizontal_resolution(display),230);
    lv_obj_set_style_bg_color(keyboard,lv_color_hex(0x131c2a),LV_PART_MAIN);
    lv_obj_set_style_bg_color(keyboard,lv_color_hex(0x202d42),LV_PART_ITEMS);
    lv_obj_set_style_text_color(keyboard,lv_color_hex(0xe4ecf4),LV_PART_ITEMS);
    /* Montserrat includes LV_SYMBOL_* glyphs used by the keyboard's actions. */
    lv_obj_set_style_text_font(keyboard,&lv_font_montserrat_20,LV_PART_ITEMS);
    lv_obj_set_style_border_color(keyboard,lv_color_hex(0x405573),LV_PART_ITEMS);
    lv_obj_set_style_bg_color(keyboard,lv_color_hex(0x2d495c),LV_PART_ITEMS|LV_STATE_PRESSED);
    lv_obj_set_style_text_color(keyboard,lv_color_hex(0x92ead5),LV_PART_ITEMS|LV_STATE_PRESSED);
    lv_obj_align(keyboard,LV_ALIGN_BOTTOM_MID,0,0);
    lv_obj_add_flag(keyboard,LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_event_cb(keyboard,keyboard_event,LV_EVENT_ALL,NULL);
    for(size_t i=0;i<widget_count;i++) {
        if(!strcmp(widgets[i].id,"app_messages") || !strcmp(widgets[i].id,"chat_messages")) {
            lv_obj_update_layout(widgets[i].object);
            bool chat=!strcmp(widgets[i].id,"chat_messages");
            if(chat)lv_obj_set_scrollbar_mode(widgets[i].object,LV_SCROLLBAR_MODE_OFF);
            lv_obj_scroll_to_y(widgets[i].object,!chat || chat_follow || number(spec,"chatReset",0)?LV_COORD_MAX:chat_scroll,LV_ANIM_OFF);
        }
    }
    lv_obj_remove_event_cb(lv_screen_active(),pointer_event);
    lv_obj_add_event_cb(lv_screen_active(),pointer_event,LV_EVENT_PRESSING,NULL);
    applying = false;
}
static void patch(json_object *updates) {
    applying = true;
    lv_obj_t *chat=NULL;
    bool follow=true;int scroll=0;
    for(size_t n=0;n<widget_count;n++)if(!strcmp(widgets[n].id,"chat_messages")) {
        chat=widgets[n].object;lv_obj_update_layout(chat);
        follow=lv_obj_get_scroll_bottom(chat)<=32;scroll=lv_obj_get_scroll_y(chat);
    }
    for (size_t n=0;n<widget_count;n++) {
        json_object *update = field(updates,widgets[n].id);
        if (update) set_widget(&widgets[n],update);
    }
    if(chat) {
        lv_obj_update_layout(chat);
        lv_obj_scroll_to_y(chat,follow?LV_COORD_MAX:scroll,LV_ANIM_OFF);
    }
    applying = false;
}
static void snapshot(void) {
    if(drm_display)whisplay_drm_capture(display,"/tmp/whisplay-lvgl-scanout.ppm");
    lv_draw_buf_t *buf=lv_snapshot_take(lv_screen_active(),LV_COLOR_FORMAT_RGB888);
    if (!buf) return;
    FILE *f=fopen("/tmp/whisplay-lvgl.ppm","wb");
    if (f) {
        fprintf(f,"P6\n%u %u\n255\n",buf->header.w,buf->header.h);
        for (uint32_t y=0;y<buf->header.h;y++)
            for (uint32_t x=0;x<buf->header.w;x++) {
                uint8_t *p=buf->data+y*buf->header.stride+x*3;
                uint8_t rgb[3]={p[2],p[1],p[0]};
                fwrite(rgb,1,3,f);
            }
        fclose(f);
    }
    lv_draw_buf_destroy(buf);
}
static void command(const char *line) {
    json_object *message=json_tokener_parse(line);
    if (!message) return;
    const char *cmd=string(message,"cmd","");
    if (!strcmp(cmd,"scene")) scene(message);
    else if (!strcmp(cmd,"patch")) patch(field(message,"updates"));
    else if (!strcmp(cmd,"snapshot")) take_snapshot=1;
    else if (!strcmp(cmd,"rotation")) {
        lv_display_set_rotation(display,(lv_display_rotation_t)(((360-number(message,"angle",0))%360)/90));
        if(drm_display)whisplay_drm_resize(display);
        fprintf(stderr,"LVGL rotation %d logical %dx%d\n",number(message,"angle",0),lv_display_get_horizontal_resolution(display),lv_display_get_vertical_resolution(display));
    }
    json_object_put(message);
}
static void headless_flush(lv_display_t *d,const lv_area_t *a,uint8_t *p) {
    (void)a;(void)p;lv_display_flush_ready(d);
}
int main(int argc,char **argv) {
    struct sigaction action={0};
    action.sa_handler=stop;action.sa_flags=SA_RESTART;sigemptyset(&action.sa_mask);
    sigaction(SIGTERM,&action,NULL);sigaction(SIGINT,&action,NULL);sigaction(SIGUSR1,&action,NULL);
    lv_init();lv_tick_set_cb(ticks);lv_log_register_print_cb(log_message);
    font_path=getenv("WHISPLAY_LVGL_FONT");
    const char *driver=getenv("WHISPLAY_LVGL_DRIVER");
    bool headless=(argc>1 && !strcmp(argv[1],"--headless")) || (driver && !strcmp(driver,"headless"));
    if (headless) {
        display=lv_display_create(480,640);
        void *buffer=malloc(480*40*4);
        lv_display_set_buffers(display,buffer,NULL,480*40*4,LV_DISPLAY_RENDER_MODE_PARTIAL);
        lv_display_set_flush_cb(display,headless_flush);
    } else if (driver && !strcmp(driver,"fbdev")) {
        display=lv_linux_fbdev_create();
        lv_linux_fbdev_set_file(display,getenv("WHISPLAY_LVGL_FB")?getenv("WHISPLAY_LVGL_FB"):"/dev/fb0");
    } else {
        drm_display=true;
        display=lv_linux_drm_create();
        lv_linux_drm_set_file(display,getenv("WHISPLAY_LVGL_DRM")?getenv("WHISPLAY_LVGL_DRM"):"/dev/dri/card0",-1);
    }
    lv_theme_t *theme=lv_theme_default_init(display,lv_color_hex(0x44f28a),lv_color_hex(0x92ead5),true,font(20,false));
    lv_display_set_theme(display,theme);
    const char *touch=getenv("WHISPLAY_LVGL_TOUCH");
    if (!headless && touch) {
        touch_fd=open(touch,O_RDONLY|O_NONBLOCK);
        if(touch_fd<0){perror("Touch input");return 1;}
        struct input_absinfo info;
        /* evdev suppresses unchanged axes across VT switches and reopen. */
        if(ioctl(touch_fd,EVIOCGABS(ABS_X),&info)==0){
            touch_max_x=info.maximum;
            touch_x=info.value;
        }
        if(ioctl(touch_fd,EVIOCGABS(ABS_Y),&info)==0){
            touch_max_y=info.maximum;
            touch_y=info.value;
        }
        pointer=lv_indev_create();
        lv_indev_set_type(pointer,LV_INDEV_TYPE_POINTER);
        lv_indev_set_read_cb(pointer,read_touch);
        lv_indev_set_display(pointer,display);
        lv_indev_add_event_cb(pointer,pointer_event,LV_EVENT_ALL,NULL);
    }
    fprintf(stderr,"Whisplay Plus LVGL ready %dx%d\n",lv_display_get_horizontal_resolution(display),lv_display_get_vertical_resolution(display));
    setvbuf(stdout,NULL,_IOLBF,0);
    fcntl(STDIN_FILENO,F_SETFL,O_NONBLOCK);
    char *input=malloc(1024*1024+1);
    size_t used=0;
    while (running) {
        char block[8192];
        ssize_t n=read(STDIN_FILENO,block,sizeof(block));
        if (n==0) break;
        if (n>0) {
            if (used+(size_t)n>1024*1024) { fprintf(stderr,"Oversized UI command\n");break; }
            memcpy(input+used,block,n);used+=n;input[used]=0;
            char *begin=input,*end;
            while ((end=strchr(begin,'\n'))) { *end=0;command(begin);begin=end+1; }
            used-=begin-input;memmove(input,begin,used);
        }
        if (deferred_scene && (!pointer || lv_indev_get_state(pointer)!=LV_INDEV_STATE_PRESSED)) {
            json_object *pending=deferred_scene;deferred_scene=NULL;scene(pending);json_object_put(pending);
        }
        static bool was_pressed;
        if(pointer) {
            bool down=lv_indev_get_state(pointer)==LV_INDEV_STATE_PRESSED;
            if(down && !was_pressed){lv_point_t p;lv_indev_get_point(pointer,&p);touch_start_x=p.x;}
            was_pressed=down;
        }
        lv_timer_handler();
        pager_poll();
        if (take_snapshot) { take_snapshot=0;snapshot(); }
        struct timespec nap={0,10000000};nanosleep(&nap,NULL);
    }
    if (deferred_scene) json_object_put(deferred_scene);
    free(input);
    lv_deinit();
    return 0;
}
